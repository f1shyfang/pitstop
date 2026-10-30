import { describe, expect, it, vi } from "vitest";
import type { CreativeTransaction } from "../domain/contracts";
import { resolveReadyMediaReference } from "./ready-media";

function transaction(row: Record<string, unknown> | null) {
  return {
    unsafe: vi.fn(async () => (row ? [row] : [])),
  } as unknown as CreativeTransaction;
}

function readyRow(
  overrides: Record<string, unknown> = {},
): Record<string, unknown> {
  return {
    id: "media-id",
    version: 3,
    context: "library",
    mime: "video/mp4",
    byte_size: 1024,
    checksum_sha256: "a".repeat(64),
    object_key: "private/workspace/media",
    storage_version: "object-v3",
    width: 1280,
    height: 720,
    duration_ms: 180_000,
    ...overrides,
  };
}

describe("resolveReadyMediaReference measured policy", () => {
  it("accepts the inclusive Brand general-video duration and rejects longer media", async () => {
    const accepted = await resolveReadyMediaReference(transaction(readyRow()), {
      workspaceId: "workspace-id",
      mediaId: "media-id",
      version: 3,
      purpose: "video",
    });
    expect(accepted).toMatchObject({
      purpose: "video",
      mime: "video/mp4",
      bytes: 1024,
      durationMs: 180_000,
    });

    const overLimit = await resolveReadyMediaReference(
      transaction(readyRow({ duration_ms: 180_001 })),
      {
        workspaceId: "workspace-id",
        mediaId: "media-id",
        version: 3,
        purpose: "video",
      },
    );
    expect(overLimit).toBeNull();
  });

  it("preserves the 10-minute duration for non-Brand video contexts", async () => {
    const accepted = await resolveReadyMediaReference(
      transaction(readyRow({ context: "composer", duration_ms: 600_000 })),
      {
        workspaceId: "workspace-id",
        mediaId: "media-id",
        version: 3,
        purpose: "video",
      },
    );
    expect(accepted?.durationMs).toBe(600_000);

    const overLimit = await resolveReadyMediaReference(
      transaction(readyRow({ context: "custom", duration_ms: 600_001 })),
      {
        workspaceId: "workspace-id",
        mediaId: "media-id",
        version: 3,
        purpose: "video",
      },
    );
    expect(overLimit).toBeNull();
  });

  it("rejects malformed byte, duration, version, and dimension metadata", async () => {
    for (const byte_size of [Number.NaN, Number.POSITIVE_INFINITY, -1, 1.5]) {
      const result = await resolveReadyMediaReference(
        transaction(readyRow({ byte_size })),
        {
          workspaceId: "workspace-id",
          mediaId: "media-id",
          version: 3,
          purpose: "video",
        },
      );
      expect(result).toBeNull();
    }

    for (const duration_ms of [
      Number.NaN,
      Number.POSITIVE_INFINITY,
      -1,
      0,
      1.5,
    ]) {
      const result = await resolveReadyMediaReference(
        transaction(readyRow({ duration_ms })),
        {
          workspaceId: "workspace-id",
          mediaId: "media-id",
          version: 3,
          purpose: "video",
        },
      );
      expect(result).toBeNull();
    }

    for (const version of [0, -1, Number.NaN, Number.POSITIVE_INFINITY, 1.5]) {
      const result = await resolveReadyMediaReference(transaction(readyRow()), {
        workspaceId: "workspace-id",
        mediaId: "media-id",
        version,
        purpose: "video",
      });
      expect(result).toBeNull();
    }

    const badDimension = await resolveReadyMediaReference(
      transaction(readyRow({ width: 4097 })),
      {
        workspaceId: "workspace-id",
        mediaId: "media-id",
        version: 3,
        purpose: "video",
      },
    );
    expect(badDimension).toBeNull();
  });

  it("uses explicit MIME allowlists for images, videos, and pronunciation audio", async () => {
    const unsupportedImage = await resolveReadyMediaReference(
      transaction(readyRow({ mime: "image/gif", duration_ms: null })),
      {
        workspaceId: "workspace-id",
        mediaId: "media-id",
        version: 3,
        purpose: "image",
      },
    );
    expect(unsupportedImage).toBeNull();

    const unsupportedAudio = await resolveReadyMediaReference(
      transaction(
        readyRow({
          context: "pronunciation_audio",
          mime: "audio/flac",
          width: null,
          height: null,
          duration_ms: 20_000,
        }),
      ),
      {
        workspaceId: "workspace-id",
        mediaId: "media-id",
        version: 3,
        purpose: "pronunciation_audio",
      },
    );
    expect(unsupportedAudio).toBeNull();

    for (const mime of [
      "audio/mpeg",
      "audio/mp4",
      "audio/wav",
      "audio/ogg",
      "audio/webm",
    ] as const) {
      const accepted = await resolveReadyMediaReference(
        transaction(
          readyRow({
            context: "pronunciation_audio",
            mime,
            width: null,
            height: null,
            duration_ms: 60_000,
          }),
        ),
        {
          workspaceId: "workspace-id",
          mediaId: "media-id",
          version: 3,
          purpose: "pronunciation_audio",
        },
      );
      expect(accepted?.mime).toBe(mime);
    }
  });
});
