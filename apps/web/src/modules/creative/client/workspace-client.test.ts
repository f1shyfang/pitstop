import { afterEach, describe, expect, it, vi } from "vitest";
import {
  type CreativeWorkspaceApi,
  uploadCreativeMedia,
} from "./workspace-client";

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
        uploadMethod: "POST",
        uploadUrl: "https://storage.example.test/signed-post",
        uploadFields: { key: "workspace-object", policy: "signed-policy" },
        uploadToken: "finalize-token",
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
      .mockResolvedValue(new Response(null, { status: 200 }));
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
        body: JSON.stringify({ context: "library", declaredBytes: 3 }),
      },
    );
    expect(fetchMock).toHaveBeenCalledWith(
      "https://storage.example.test/signed-post",
      expect.objectContaining({
        method: "POST",
        credentials: "omit",
        redirect: "error",
      }),
    );
    const uploadBody = fetchMock.mock.calls[0]?.[1]?.body;
    expect(uploadBody).toBeInstanceOf(FormData);
    expect((uploadBody as FormData).get("key")).toBe("workspace-object");
    expect((uploadBody as FormData).get("policy")).toBe("signed-policy");
    expect((uploadBody as FormData).get("file")).toMatchObject({
      name: "test.png",
      type: "image/png",
      size: 3,
    });
    expect(request).toHaveBeenNthCalledWith(
      2,
      "/api/workspaces/:workspaceId/creative/media/upload-1/finalize",
      {
        method: "POST",
        body: JSON.stringify({ uploadToken: "finalize-token" }),
      },
    );
    expect(result).toMatchObject({ id: "media-1", status: "ready" });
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
        uploadMethod: "POST",
        uploadUrl: "https://storage.example.test/signed-post",
        uploadFields: {},
        uploadToken: "finalize-token",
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
    vi.stubGlobal(
      "fetch",
      vi.fn().mockResolvedValue(new Response(null, { status: 200 })),
    );
    const file = Object.assign(new Blob(["png"], { type: "image/png" }), {
      name: "test.png",
    }) as File;

    await expect(
      uploadCreativeMedia(
        workspaceApi(request as unknown as CreativeWorkspaceApi["request"]),
        file,
        "library",
      ),
    ).rejects.toThrow("The upload is still being verified");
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
});
