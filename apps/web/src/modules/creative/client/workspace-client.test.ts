import { afterEach, describe, expect, it, vi } from "vitest";
import {
  toCreativeReadyAssetRef,
  uploadCreativeMedia,
  uploadCreativeMediaWithState,
} from "./media-upload";
import type { CreativeWorkspaceApi } from "./workspace-scope";

afterEach(() => {
  vi.unstubAllGlobals();
});

function workspaceApi(
  request: CreativeWorkspaceApi["request"],
): CreativeWorkspaceApi {
  return {
    request: <T>(path: string, init?: RequestInit) => request<T>(path, init),
  };
}

describe("uploadCreativeMedia", () => {
  it("uses the workspace API upload grant and only returns a ready finalized media record", async () => {
    const request = vi.fn<CreativeWorkspaceApi["request"]>();
    request
      .mockResolvedValueOnce({
        uploadId: "upload-1",
        uploadToken: "a".repeat(64),
        storageOrigin: "https://storage.example.test",
        partSize: 8_388_608,
        expectedParts: 1,
        parts: [
          {
            partNumber: 1,
            url: "https://storage.example.test/upload-1?part=1&signature=one",
            headers: { "Content-Type": "application/octet-stream" },
          },
        ],
        expiresAt: "2030-01-01T00:00:00.000Z",
      })
      .mockResolvedValueOnce({
        media: {
          id: "media-1",
          context: "library",
          mimeType: "image/png",
          bytes: 3,
          mediaType: "image",
          status: "ready",
          version: 1,
        },
      });
    const api = workspaceApi(
      request as unknown as CreativeWorkspaceApi["request"],
    );
    const fetchMock = vi
      .fn()
      .mockResolvedValue(
        new Response(null, { status: 200, headers: { etag: '"etag-one"' } }),
      );
    vi.stubGlobal("fetch", fetchMock);
    const file = Object.assign(new Blob(["png"], { type: "image/png" }), {
      name: "test.png",
    }) as File;

    const result = await uploadCreativeMedia(api, file, "library");

    expect(request).toHaveBeenNthCalledWith(
      1,
      "/api/workspaces/:workspaceId/creative/media/uploads",
      {
        method: "POST",
        headers: { "Idempotency-Key": expect.any(String) },
        body: JSON.stringify({ context: "library", declaredBytes: 3 }),
      },
    );
    expect(request).toHaveBeenNthCalledWith(
      2,
      "/api/workspaces/:workspaceId/creative/media/upload-1/finalize",
      {
        method: "POST",
        body: JSON.stringify({
          uploadToken: "a".repeat(64),
          parts: [{ partNumber: 1, etag: '"etag-one"' }],
        }),
      },
    );
    expect(fetchMock).toHaveBeenCalledWith(
      "https://storage.example.test/upload-1?part=1&signature=one",
      expect.objectContaining({
        method: "PUT",
        credentials: "omit",
        redirect: "error",
        headers: { "Content-Type": "application/octet-stream" },
      }),
    );
    expect(result).toMatchObject({ id: "media-1", status: "ready" });
  });

  it("uploads ordered 8 MiB parts and finalizes only their ETags", async () => {
    const partSize = 8_388_608;
    const request = vi
      .fn<CreativeWorkspaceApi["request"]>()
      .mockResolvedValueOnce({
        uploadId: "upload-chunked",
        uploadToken: "c".repeat(64),
        storageOrigin: "https://storage.example.test",
        partSize,
        expectedParts: 2,
        parts: [
          {
            partNumber: 1,
            url: "https://storage.example.test/one",
            headers: { "Content-Type": "application/octet-stream" },
          },
          {
            partNumber: 2,
            url: "https://storage.example.test/two",
            headers: { "Content-Type": "application/octet-stream" },
          },
        ],
        expiresAt: "2030-01-01T00:00:00.000Z",
      })
      .mockResolvedValueOnce({
        media: {
          id: "media-chunked",
          context: "custom",
          mimeType: "video/mp4",
          bytes: partSize + 2,
          mediaType: "video",
          status: "ready",
          version: 1,
        },
      });
    const file = Object.assign(
      new Blob([new Uint8Array(partSize + 2)], { type: "video/mp4" }),
      { name: "clip.mp4" },
    ) as File;
    const fetchMock = vi
      .fn()
      .mockResolvedValueOnce(
        new Response(null, { status: 200, headers: { etag: '"etag-1"' } }),
      )
      .mockResolvedValueOnce(
        new Response(null, { status: 200, headers: { etag: '"etag-2"' } }),
      );
    vi.stubGlobal("fetch", fetchMock);

    await uploadCreativeMedia(
      workspaceApi(request as unknown as CreativeWorkspaceApi["request"]),
      file,
      "custom",
    );

    expect(fetchMock.mock.calls.map(([url]) => url)).toEqual([
      "https://storage.example.test/one",
      "https://storage.example.test/two",
    ]);
    expect(fetchMock.mock.calls[0]?.[1]?.body).toMatchObject({
      size: partSize,
    });
    expect(fetchMock.mock.calls[1]?.[1]?.body).toMatchObject({ size: 2 });
    expect(request).toHaveBeenLastCalledWith(
      "/api/workspaces/:workspaceId/creative/media/upload-chunked/finalize",
      {
        method: "POST",
        body: JSON.stringify({
          uploadToken: "c".repeat(64),
          parts: [
            { partNumber: 1, etag: '"etag-1"' },
            { partNumber: 2, etag: '"etag-2"' },
          ],
        }),
      },
    );
  });

  it("rejects multipart URLs outside the configured storage origin", async () => {
    const request = vi
      .fn<CreativeWorkspaceApi["request"]>()
      .mockResolvedValueOnce({
        uploadId: "upload-origin-mismatch",
        uploadToken: "f".repeat(64),
        storageOrigin: "https://storage.example.test",
        partSize: 8_388_608,
        expectedParts: 1,
        parts: [
          {
            partNumber: 1,
            url: "https://attacker.example.test/upload",
            headers: { "Content-Type": "application/octet-stream" },
          },
        ],
      });
    const fetchMock = vi.fn();
    vi.stubGlobal("fetch", fetchMock);
    const file = Object.assign(new Blob(["png"], { type: "image/png" }), {
      name: "test.png",
    }) as File;

    await expect(
      uploadCreativeMedia(
        workspaceApi(request as unknown as CreativeWorkspaceApi["request"]),
        file,
        "library",
      ),
    ).rejects.toThrow("The secure multipart upload destination is invalid");
    expect(fetchMock).not.toHaveBeenCalled();
  });

  it("does not retry an ambiguous part upload or finalize without its ETag", async () => {
    const request = vi
      .fn<CreativeWorkspaceApi["request"]>()
      .mockResolvedValueOnce({
        uploadId: "upload-ambiguous",
        uploadToken: "d".repeat(64),
        storageOrigin: "https://storage.example.test",
        partSize: 8_388_608,
        expectedParts: 1,
        parts: [
          {
            partNumber: 1,
            url: "https://storage.example.test/ambiguous",
            headers: { "Content-Type": "application/octet-stream" },
          },
        ],
        expiresAt: "2030-01-01T00:00:00.000Z",
      });
    const fetchMock = vi
      .fn()
      .mockResolvedValue(new Response(null, { status: 200 }));
    vi.stubGlobal("fetch", fetchMock);
    const file = Object.assign(new Blob(["png"], { type: "image/png" }), {
      name: "test.png",
    }) as File;

    await expect(
      uploadCreativeMedia(
        workspaceApi(request as unknown as CreativeWorkspaceApi["request"]),
        file,
        "library",
      ),
    ).rejects.toThrow("A media upload part could not be verified");
    expect(fetchMock).toHaveBeenCalledTimes(1);
    expect(request).toHaveBeenCalledTimes(1);
  });

  it("stops before the next part and skips finalize after workspace generation changes", async () => {
    let current = true;
    const request = vi
      .fn<CreativeWorkspaceApi["request"]>()
      .mockResolvedValueOnce({
        uploadId: "upload-stale",
        uploadToken: "e".repeat(64),
        storageOrigin: "https://storage.example.test",
        partSize: 8_388_608,
        expectedParts: 2,
        parts: [
          {
            partNumber: 1,
            url: "https://storage.example.test/one",
            headers: { "Content-Type": "application/octet-stream" },
          },
          {
            partNumber: 2,
            url: "https://storage.example.test/two",
            headers: { "Content-Type": "application/octet-stream" },
          },
        ],
      });
    const api: CreativeWorkspaceApi = {
      request: <T>(path: string, init?: RequestInit) =>
        request(path, init) as Promise<T>,
      isCurrent: () => current,
    };
    const fetchMock = vi.fn().mockImplementation(async () => {
      current = false;
      return new Response(null, {
        status: 200,
        headers: { etag: '"etag-one"' },
      });
    });
    vi.stubGlobal("fetch", fetchMock);
    const file = Object.assign(
      new Blob([new Uint8Array(8_388_610)], { type: "video/mp4" }),
      { name: "clip.mp4" },
    ) as File;

    await expect(
      uploadCreativeMedia(api, file, "custom"),
    ).rejects.toMatchObject({ name: "AbortError" });
    expect(fetchMock).toHaveBeenCalledTimes(1);
    expect(request).toHaveBeenCalledTimes(1);
  });

  it("does not make a request for unsupported files", async () => {
    const request = vi.fn<CreativeWorkspaceApi["request"]>();
    const file = Object.assign(new Blob(["text"], { type: "text/plain" }), {
      name: "notes.txt",
    }) as File;

    await expect(
      uploadCreativeMedia(
        workspaceApi(request as unknown as CreativeWorkspaceApi["request"]),
        file,
        "persona_base",
      ),
    ).rejects.toThrow("Choose a JPG, PNG, WebP image, MP4, or MOV video");
    expect(request).not.toHaveBeenCalled();
  });

  it("does not present a staged upload as usable media", async () => {
    const request = vi
      .fn<CreativeWorkspaceApi["request"]>()
      .mockResolvedValueOnce({
        uploadId: "upload-2",
        uploadToken: "b".repeat(64),
        storageOrigin: "https://storage.example.test",
        partSize: 8_388_608,
        expectedParts: 1,
        parts: [
          {
            partNumber: 1,
            url: "https://storage.example.test/upload-2?part=1",
            headers: { "Content-Type": "application/octet-stream" },
          },
        ],
      })
      .mockResolvedValueOnce({
        media: {
          id: "media-2",
          context: "library",
          mimeType: "image/png",
          bytes: 3,
          mediaType: "image",
          status: "validating",
          version: 1,
        },
      });
    const file = Object.assign(new Blob(["png"], { type: "image/png" }), {
      name: "test.png",
    }) as File;
    vi.stubGlobal(
      "fetch",
      vi
        .fn()
        .mockResolvedValue(
          new Response(null, { status: 200, headers: { etag: '"etag"' } }),
        ),
    );

    await expect(
      uploadCreativeMedia(
        workspaceApi(request as unknown as CreativeWorkspaceApi["request"]),
        file,
        "library",
      ),
    ).rejects.toThrow("The upload is still being verified");
  });

  it("exports only a ready asset reference and reports upload state transitions", async () => {
    const request = vi
      .fn<CreativeWorkspaceApi["request"]>()
      .mockResolvedValueOnce({
        uploadId: "upload-state",
        uploadToken: "g".repeat(64),
        storageOrigin: "https://storage.example.test",
        partSize: 8_388_608,
        expectedParts: 1,
        parts: [
          {
            partNumber: 1,
            url: "https://storage.example.test/part",
            headers: { "Content-Type": "application/octet-stream" },
          },
        ],
      })
      .mockResolvedValueOnce({
        media: {
          id: "media-state",
          context: "library",
          mimeType: "image/png",
          bytes: 3,
          mediaType: "image",
          status: "ready",
          version: 7,
        },
      });
    const states: unknown[] = [];
    vi.stubGlobal(
      "fetch",
      vi.fn().mockResolvedValue(
        new Response(null, {
          status: 200,
          headers: { etag: '"state-etag"' },
        }),
      ),
    );
    const file = Object.assign(new Blob(["png"], { type: "image/png" }), {
      name: "test.png",
    }) as File;

    const result = await uploadCreativeMediaWithState(
      workspaceApi(request as unknown as CreativeWorkspaceApi["request"]),
      file,
      "library",
      (state) => states.push(state),
    );

    expect(result).toEqual({
      status: "ready",
      asset: { assetId: "media-state", version: "7", status: "ready" },
    });
    expect(states.map((state) => (state as { status: string }).status)).toEqual(
      ["uploading", "uploading", "uploading", "processing", "ready"],
    );
    expect(() =>
      toCreativeReadyAssetRef({
        id: "media-state",
        context: "library",
        mimeType: "image/png",
        bytes: 3,
        mediaType: "image",
        status: "validating",
        version: 7,
      }),
    ).toThrow("Only verified ready media can be attached");
  });

  it("allows the audio context only up to its declared size bound", async () => {
    const request = vi.fn<CreativeWorkspaceApi["request"]>();
    const tooLarge = Object.assign(
      new Blob([new Uint8Array(10_485_761)], { type: "audio/mpeg" }),
      { name: "voice.mp3" },
    ) as File;

    await expect(
      uploadCreativeMedia(
        workspaceApi(request as unknown as CreativeWorkspaceApi["request"]),
        tooLarge,
        "pronunciation_audio",
      ),
    ).rejects.toThrow("Audio recordings must be 10 MiB or smaller");
    expect(request).not.toHaveBeenCalled();
  });

  it("returns a persistent failed state with a bounded error code", async () => {
    const request = vi.fn<CreativeWorkspaceApi["request"]>();
    const states: unknown[] = [];
    const file = Object.assign(new Blob(["text"], { type: "text/plain" }), {
      name: "notes.txt",
    }) as File;

    await expect(
      uploadCreativeMediaWithState(
        workspaceApi(request as unknown as CreativeWorkspaceApi["request"]),
        file,
        "library",
        (state) => states.push(state),
      ),
    ).resolves.toEqual({ status: "failed", code: "UPLOAD_FAILED" });
    expect(states.at(-1)).toEqual({ status: "failed", code: "UPLOAD_FAILED" });
    expect(request).not.toHaveBeenCalled();
  });
});
