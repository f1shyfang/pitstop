import { afterEach, describe, expect, it, vi } from "vitest";
import { type CreativeMediaRecord, uploadCreativeMedia } from "./media-upload";
import type { CreativeWorkspaceApi } from "./workspace-scope";

const mediaId = "00000000-0000-4000-8000-000000000101";
const uploadId = "00000000-0000-4000-8000-000000000102";
const bytes = new Uint8Array([137, 80, 78, 71, 13, 10, 26, 10, 0]);

const readyMedia: CreativeMediaRecord = {
  id: mediaId,
  context: "library",
  mimeType: "image/png",
  bytes: bytes.length,
  mediaType: "image",
  status: "ready",
  version: 1,
};

const uploadSession = {
  status: "uploading",
  uploadId,
  uploadToken:
    "ephemeral-session-token-that-is-long-enough-for-client-validation",
  storageOrigin: "https://storage.example.test",
  partSize: 8_388_608,
  expectedParts: 1,
  parts: [
    {
      partNumber: 1,
      url: "https://storage.example.test/upload?signature=test",
      headers: {
        "Content-Type": "application/octet-stream",
        "Content-Length": String(bytes.length),
      },
    },
  ],
  expiresAt: new Date(Date.now() + 60_000).toISOString(),
};

function makeFile() {
  return new File([bytes], "logo.png", { type: "image/png" });
}

function makeApi(
  request: CreativeWorkspaceApi["request"],
  options: { signal?: AbortSignal; isCurrent?: () => boolean } = {},
): CreativeWorkspaceApi {
  return {
    request,
    signal: options.signal,
    isCurrent: options.isCurrent,
  };
}

function idempotencyKey(request: ReturnType<typeof vi.fn>, index: number) {
  const init = request.mock.calls[index]?.[1];
  return new Headers(init?.headers).get("Idempotency-Key");
}

afterEach(() => {
  vi.restoreAllMocks();
  vi.unstubAllGlobals();
});

describe("Creative upload idempotency", () => {
  it("starts a new intent only after the server confirms the old session ended", async () => {
    const file = makeFile();
    const request = vi
      .fn()
      .mockRejectedValueOnce(new TypeError("response was lost"))
      .mockRejectedValueOnce(
        Object.assign(new Error("cleanup pending"), {
          code: "UPLOAD_SESSION_PENDING",
        }),
      )
      .mockRejectedValueOnce(
        Object.assign(new Error("session ended"), {
          code: "UPLOAD_SESSION_ENDED",
        }),
      )
      .mockResolvedValueOnce({ status: "ready", media: readyMedia });
    const api = makeApi(request as CreativeWorkspaceApi["request"]);
    await expect(uploadCreativeMedia(api, file, "library")).rejects.toThrow(
      "response was lost",
    );
    await expect(uploadCreativeMedia(api, file, "library")).rejects.toThrow(
      "cleanup pending",
    );
    await expect(uploadCreativeMedia(api, file, "library")).resolves.toEqual(
      readyMedia,
    );
    expect(request).toHaveBeenCalledTimes(4);
    expect(idempotencyKey(request, 1)).toBe(idempotencyKey(request, 0));
    expect(idempotencyKey(request, 2)).toBe(idempotencyKey(request, 0));
    expect(idempotencyKey(request, 3)).not.toBe(idempotencyKey(request, 0));
  });

  it("bounds automatic restarts if the server repeatedly reports an ended session", async () => {
    const request = vi.fn().mockRejectedValue(
      Object.assign(new Error("session ended"), {
        code: "UPLOAD_SESSION_ENDED",
      }),
    );
    await expect(
      uploadCreativeMedia(
        makeApi(request as CreativeWorkspaceApi["request"]),
        makeFile(),
        "library",
      ),
    ).rejects.toThrow("session ended");
    expect(request).toHaveBeenCalledTimes(2);
  });
  it("reuses the file key after a lost begin response", async () => {
    const file = makeFile();
    const request = vi
      .fn()
      .mockRejectedValueOnce(new TypeError("response was lost"))
      .mockResolvedValueOnce(uploadSession)
      .mockResolvedValueOnce({ media: readyMedia });
    const api = makeApi(request as unknown as CreativeWorkspaceApi["request"]);
    const partUpload = vi.fn(
      async (_input: RequestInfo | URL, _init?: RequestInit) =>
        new Response(null, { status: 200, headers: { etag: '"part-etag"' } }),
    );
    vi.stubGlobal("fetch", partUpload);

    await expect(uploadCreativeMedia(api, file, "library")).rejects.toThrow(
      "response was lost",
    );
    await expect(uploadCreativeMedia(api, file, "library")).resolves.toEqual(
      readyMedia,
    );

    const firstKey = idempotencyKey(request, 0);
    expect(firstKey).toMatch(
      /^[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i,
    );
    expect(idempotencyKey(request, 1)).toBe(firstKey);
    expect(request.mock.calls[0]?.[0]).toBe(
      "/api/workspaces/:workspaceId/creative/media/uploads",
    );
    expect(request.mock.calls[1]?.[0]).toBe(
      "/api/workspaces/:workspaceId/creative/media/uploads",
    );
    expect(JSON.parse(String(request.mock.calls[1]?.[1]?.body))).toEqual({
      context: "library",
      declaredBytes: file.size,
    });
    expect(partUpload).toHaveBeenCalledTimes(1);
    const fetchInit = partUpload.mock.calls[0]?.[1];
    if (!fetchInit || !(fetchInit.body instanceof Blob))
      throw new Error("Expected the request to contain the Blob part.");
    expect(fetchInit.body.size).toBe(file.size);
    expect(new Headers(fetchInit?.headers).get("content-type")).toBe(
      "application/octet-stream",
    );
    expect(new Headers(fetchInit?.headers).has("content-length")).toBe(false);
    expect(request.mock.calls[2]?.[0]).toContain(
      `/creative/media/${uploadId}/finalize`,
    );
  });

  it("uses the same-key ready replay after a lost finalize response", async () => {
    const file = makeFile();
    const request = vi
      .fn()
      .mockResolvedValueOnce(uploadSession)
      .mockRejectedValueOnce(new TypeError("finalize response was lost"))
      .mockResolvedValueOnce({ status: "ready", media: readyMedia });
    const api = makeApi(request as unknown as CreativeWorkspaceApi["request"]);
    const partUpload = vi.fn(
      async () =>
        new Response(null, { status: 200, headers: { etag: '"part-etag"' } }),
    );
    vi.stubGlobal("fetch", partUpload);

    await expect(uploadCreativeMedia(api, file, "library")).rejects.toThrow(
      "finalize response was lost",
    );
    await expect(uploadCreativeMedia(api, file, "library")).resolves.toEqual(
      readyMedia,
    );

    const firstKey = idempotencyKey(request, 0);
    expect(idempotencyKey(request, 2)).toBe(firstKey);
    expect(partUpload).toHaveBeenCalledTimes(1);
    expect(
      request.mock.calls.filter(([path]) =>
        path.includes("/creative/media/uploads"),
      ),
    ).toHaveLength(2);
    expect(
      request.mock.calls.filter(
        ([path]) =>
          path.includes("/creative/media/") && path.includes("/finalize"),
      ),
    ).toHaveLength(1);
  });

  it("reuses a lost-response key across fresh API wrappers in the same scope", async () => {
    const file = makeFile();
    const intentScope = {};
    const request = vi
      .fn()
      .mockRejectedValueOnce(new TypeError("response was lost"))
      .mockResolvedValueOnce({ status: "ready", media: readyMedia });
    const firstApi = makeApi(
      request as unknown as CreativeWorkspaceApi["request"],
      { isCurrent: () => true },
    );
    const retryApi = makeApi(
      request as unknown as CreativeWorkspaceApi["request"],
      { isCurrent: () => true },
    );

    await expect(
      uploadCreativeMedia(firstApi, file, "library", undefined, intentScope),
    ).rejects.toThrow("response was lost");
    const key = idempotencyKey(request, 0);
    await expect(
      uploadCreativeMedia(retryApi, file, "library", undefined, intentScope),
    ).resolves.toEqual(readyMedia);
    expect(idempotencyKey(request, 1)).toBe(key);
  });

  it("does not expose a malformed ready replay as an attachable asset", async () => {
    const file = makeFile();
    const invalidMedia = { ...readyMedia, version: 0 };
    const request = vi
      .fn()
      .mockResolvedValueOnce({ status: "ready", media: invalidMedia })
      .mockResolvedValueOnce({ status: "ready", media: readyMedia });
    const api = makeApi(request as unknown as CreativeWorkspaceApi["request"]);

    await expect(uploadCreativeMedia(api, file, "library")).rejects.toThrow(
      "Only verified ready media can be attached.",
    );
    await expect(uploadCreativeMedia(api, file, "library")).resolves.toEqual(
      readyMedia,
    );
    expect(idempotencyKey(request, 1)).toBe(idempotencyKey(request, 0));
  });

  it.each([
    {
      "Content-Type": "application/octet-stream",
      "Content-Length": "8",
    },
    {
      "Content-Type": "application/octet-stream",
      "Content-Length": String(bytes.length),
      "X-Forbidden": "value",
    },
  ])(
    "rejects mismatched lengths and unexpected signed headers",
    async (headers) => {
      const file = makeFile();
      const firstPart = uploadSession.parts[0];
      if (!firstPart) throw new Error("Upload fixture is missing its part.");
      const response = {
        ...uploadSession,
        parts: [{ ...firstPart, headers }],
      };
      const request = vi.fn().mockResolvedValue(response);
      const api = makeApi(
        request as unknown as CreativeWorkspaceApi["request"],
      );
      const partUpload = vi.fn();
      vi.stubGlobal("fetch", partUpload);

      await expect(uploadCreativeMedia(api, file, "library")).rejects.toThrow(
        "The secure multipart upload destination is invalid.",
      );
      expect(partUpload).not.toHaveBeenCalled();
    },
  );

  it("keeps content-length browser-controlled for a legacy session descriptor", async () => {
    const file = makeFile();
    const legacySession = Object.fromEntries(
      Object.entries(uploadSession).filter(([key]) => key !== "status"),
    ) as Omit<typeof uploadSession, "status">;
    const legacyResponse = {
      ...legacySession,
      parts: [
        {
          ...uploadSession.parts[0]!,
          headers: { "Content-Type": "application/octet-stream" },
        },
      ],
    };
    const request = vi
      .fn()
      .mockResolvedValueOnce(legacyResponse)
      .mockResolvedValueOnce({ media: readyMedia });
    const api = makeApi(request as unknown as CreativeWorkspaceApi["request"]);
    const partUpload = vi.fn(
      async (_input: RequestInfo | URL, _init?: RequestInit) =>
        new Response(null, { status: 200, headers: { etag: '"part-etag"' } }),
    );
    vi.stubGlobal("fetch", partUpload);

    await expect(uploadCreativeMedia(api, file, "library")).resolves.toEqual(
      readyMedia,
    );
    const fetchInit = partUpload.mock.calls[0]?.[1];
    if (!fetchInit || !(fetchInit.body instanceof Blob))
      throw new Error("Expected the request to contain the Blob part.");
    expect(fetchInit.body.size).toBe(file.size);
    expect(new Headers(fetchInit?.headers).has("content-length")).toBe(false);
  });

  it("uses a new key for a newly selected file", async () => {
    const firstFile = makeFile();
    const secondFile = makeFile();
    const request = vi
      .fn()
      .mockRejectedValue(new TypeError("begin response was lost"));
    const api = makeApi(request as unknown as CreativeWorkspaceApi["request"]);

    await expect(
      uploadCreativeMedia(api, firstFile, "library"),
    ).rejects.toThrow("begin response was lost");
    await expect(
      uploadCreativeMedia(api, secondFile, "library"),
    ).rejects.toThrow("begin response was lost");

    expect(idempotencyKey(request, 1)).not.toBe(idempotencyKey(request, 0));
  });

  it("clears a stale workspace intent and does not associate its late session", async () => {
    const file = makeFile();
    const controller = new AbortController();
    let completeBegin: ((value: typeof uploadSession) => void) | undefined;
    const staleRequest = vi.fn(
      () =>
        new Promise<typeof uploadSession>((resolve) => {
          completeBegin = resolve;
        }),
    );
    const staleApi = makeApi(
      staleRequest as unknown as CreativeWorkspaceApi["request"],
      {
        signal: controller.signal,
        isCurrent: () => !controller.signal.aborted,
      },
    );
    const pendingUpload = uploadCreativeMedia(staleApi, file, "library");
    await vi.waitFor(() => expect(staleRequest).toHaveBeenCalledTimes(1));
    const staleKey = idempotencyKey(staleRequest, 0);
    controller.abort();

    const retryRequest = vi
      .fn()
      .mockRejectedValueOnce(
        Object.assign(new Error("intent pending"), { status: 409 }),
      )
      .mockResolvedValueOnce({ status: "ready", media: readyMedia });
    const nextApi = makeApi(
      retryRequest as unknown as CreativeWorkspaceApi["request"],
      { isCurrent: () => true },
    );
    await expect(uploadCreativeMedia(nextApi, file, "library")).rejects.toThrow(
      "intent pending",
    );
    await expect(
      uploadCreativeMedia(nextApi, file, "library"),
    ).resolves.toEqual(readyMedia);

    const nextKey = idempotencyKey(retryRequest, 0);
    expect(nextKey).not.toBe(staleKey);
    completeBegin?.(uploadSession);
    await expect(pendingUpload).rejects.toMatchObject({ name: "AbortError" });
    expect(idempotencyKey(retryRequest, 1)).toBe(nextKey);
    expect(retryRequest.mock.calls[0]?.[0]).toContain(
      "/creative/media/uploads",
    );
    expect(retryRequest.mock.calls[1]?.[0]).toContain(
      "/creative/media/uploads",
    );
  });

  it("fences late same-scope wrapper cleanup from its adopted retry key", async () => {
    const file = makeFile();
    const intentScope = {};
    const controller = new AbortController();
    let completeOldBegin: ((value: typeof uploadSession) => void) | undefined;
    const oldRequest = vi.fn(
      () =>
        new Promise<typeof uploadSession>((resolve) => {
          completeOldBegin = resolve;
        }),
    );
    const oldApi = makeApi(
      oldRequest as unknown as CreativeWorkspaceApi["request"],
      {
        signal: controller.signal,
        isCurrent: () => !controller.signal.aborted,
      },
    );
    const oldPending = uploadCreativeMedia(
      oldApi,
      file,
      "library",
      undefined,
      intentScope,
    );
    await vi.waitFor(() => expect(oldRequest).toHaveBeenCalledTimes(1));
    const key = idempotencyKey(oldRequest, 0);
    controller.abort();

    const retryRequest = vi
      .fn()
      .mockRejectedValueOnce(new TypeError("retry response was lost"))
      .mockResolvedValueOnce({ status: "ready", media: readyMedia });
    const retryApi = makeApi(
      retryRequest as unknown as CreativeWorkspaceApi["request"],
      { isCurrent: () => true },
    );
    await expect(
      uploadCreativeMedia(retryApi, file, "library", undefined, intentScope),
    ).rejects.toThrow("retry response was lost");
    expect(idempotencyKey(retryRequest, 0)).toBe(key);

    completeOldBegin?.(uploadSession);
    await expect(oldPending).rejects.toMatchObject({ name: "AbortError" });
    await expect(
      uploadCreativeMedia(retryApi, file, "library", undefined, intentScope),
    ).resolves.toEqual(readyMedia);
    expect(idempotencyKey(retryRequest, 1)).toBe(key);
  });

  it("keeps a new workspace retry key when the old generation settles late", async () => {
    const file = makeFile();
    const controller = new AbortController();
    let completeOldBegin: ((value: typeof uploadSession) => void) | undefined;
    const oldRequest = vi.fn(
      () =>
        new Promise<typeof uploadSession>((resolve) => {
          completeOldBegin = resolve;
        }),
    );
    const oldApi = makeApi(
      oldRequest as unknown as CreativeWorkspaceApi["request"],
      {
        signal: controller.signal,
        isCurrent: () => !controller.signal.aborted,
      },
    );
    const oldPending = uploadCreativeMedia(oldApi, file, "library");
    await vi.waitFor(() => expect(oldRequest).toHaveBeenCalledTimes(1));
    const oldKey = idempotencyKey(oldRequest, 0);

    const newRequest = vi
      .fn()
      .mockRejectedValueOnce(new TypeError("new workspace response was lost"))
      .mockResolvedValueOnce({ status: "ready", media: readyMedia });
    const newApi = makeApi(
      newRequest as unknown as CreativeWorkspaceApi["request"],
      { isCurrent: () => true },
    );
    await expect(uploadCreativeMedia(newApi, file, "library")).rejects.toThrow(
      "new workspace response was lost",
    );
    const newKey = idempotencyKey(newRequest, 0);
    expect(newKey).not.toBe(oldKey);

    controller.abort();
    completeOldBegin?.(uploadSession);
    await expect(oldPending).rejects.toMatchObject({ name: "AbortError" });

    await expect(uploadCreativeMedia(newApi, file, "library")).resolves.toEqual(
      readyMedia,
    );
    expect(idempotencyKey(newRequest, 1)).toBe(newKey);
  });
});
