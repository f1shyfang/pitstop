import { afterEach, describe, expect, it, vi } from "vitest";
import type { CreativeWorkspaceApi } from "../../creative/client/workspace-scope";
import { createBrandMediaUploadPort } from "./creative-media-upload";

const partSize = 8_388_608;
const startingScope = {
  status: "ready",
  selectedWorkspace: { id: "workspace-a" },
  generation: 7,
};

function sessionFor(size: number) {
  return {
    uploadId: `upload-${size}`,
    uploadToken: "test-upload-token-long-enough-for-validation",
    storageOrigin: "https://storage.example.test",
    partSize,
    expectedParts: 1,
    parts: [
      {
        partNumber: 1,
        url: "https://storage.example.test/part?signature=test-only",
        headers: { "Content-Type": "application/octet-stream" },
      },
    ],
    expiresAt: "2026-10-25T00:00:00.000Z",
  };
}

function readyMedia(input: {
  uploadId: string;
  context: string;
  version: number;
}) {
  return {
    media: {
      id: `asset-${input.uploadId}`,
      context: input.context,
      mimeType:
        input.context === "pronunciation_audio" ? "audio/wav" : "image/png",
      bytes: 5,
      mediaType: input.context === "pronunciation_audio" ? "audio" : "image",
      status: "ready",
      version: input.version,
    },
  };
}

function fakeWorkspaceApi(
  request: CreativeWorkspaceApi["request"],
  currentWorkspace: () => typeof startingScope = () => startingScope,
) {
  return createBrandMediaUploadPort({ request, currentWorkspace });
}

afterEach(() => {
  vi.unstubAllGlobals();
});

describe("Brand Creative upload adapter", () => {
  it("returns the exact ready asset version from Creative for product photos", async () => {
    const requests: Array<{ path: string; init?: RequestInit }> = [];
    const request: CreativeWorkspaceApi["request"] = async <T>(
      path: string,
      init?: RequestInit,
    ) => {
      requests.push({ path, init });
      if (path.endsWith("/uploads")) return sessionFor(5) as T;
      return readyMedia({
        uploadId: "upload-5",
        context: "product_image",
        version: 4,
      }) as T;
    };
    const signedPartFetch = vi.fn(
      async () =>
        new Response(null, {
          status: 200,
          headers: { etag: "etag-from-test-storage" },
        }),
    );
    vi.stubGlobal("fetch", signedPartFetch);
    const port = fakeWorkspaceApi(request);
    const progress: Array<{ phase: string; completedFiles: number }> = [];
    const signal = new AbortController().signal;

    const result = await port.uploadFiles({
      workspaceId: "workspace-a",
      generation: 7,
      purpose: "product_image",
      files: [new File(["image"], "product.png", { type: "image/png" })],
      signal,
      onProgress: (value) => progress.push(value),
    });

    expect(requests.map((item) => item.path)).toEqual([
      "/api/workspaces/:workspaceId/creative/media/uploads",
      "/api/workspaces/:workspaceId/creative/media/upload-5/finalize",
    ]);
    expect(JSON.parse(String(requests[0]?.init?.body))).toEqual({
      context: "product_image",
      declaredBytes: 5,
    });
    expect(JSON.parse(String(requests[1]?.init?.body))).toEqual({
      uploadToken: "test-upload-token-long-enough-for-validation",
      parts: [{ partNumber: 1, etag: "etag-from-test-storage" }],
    });
    expect(requests[0]?.init?.signal).toBe(signal);
    expect(requests[1]?.init?.signal).toBe(signal);
    expect(signedPartFetch).toHaveBeenCalledWith(
      expect.stringContaining("https://storage.example.test/part?"),
      expect.objectContaining({
        credentials: "omit",
        redirect: "error",
        signal: expect.any(AbortSignal),
      }),
    );
    expect(result).toEqual([
      {
        assetId: "asset-upload-5",
        version: "4",
        name: "product.png",
        mimeType: "image/png",
      },
    ]);
    expect(progress.at(-1)).toEqual({
      phase: "checking",
      completedFiles: 1,
      totalFiles: 1,
    });
  });

  it("reuses the same intent key across Brand API wrappers after a lost begin response", async () => {
    const calls: Array<{ path: string; init?: RequestInit }> = [];
    let beginCount = 0;
    const request: CreativeWorkspaceApi["request"] = async <T>(
      path: string,
      init?: RequestInit,
    ) => {
      calls.push({ path, init });
      if (path.endsWith("/uploads")) {
        beginCount += 1;
        if (beginCount === 1) throw new TypeError("lost begin response");
        return {
          status: "ready",
          media: readyMedia({
            uploadId: "upload-5",
            context: "product_image",
            version: 4,
          }).media,
        } as T;
      }
      throw new Error("Ready replay must not finalize.");
    };
    const port = fakeWorkspaceApi(request);
    const file = new File(["image"], "product.png", { type: "image/png" });
    const scope = {
      workspaceId: "workspace-a",
      generation: 7,
      purpose: "product_image" as const,
      files: [file],
    };

    await expect(
      port.uploadFiles({ ...scope, signal: new AbortController().signal }),
    ).rejects.toThrow("UPLOAD_FAILED");
    await expect(
      port.uploadFiles({ ...scope, signal: new AbortController().signal }),
    ).resolves.toEqual([
      {
        assetId: "asset-upload-5",
        version: "4",
        name: "product.png",
        mimeType: "image/png",
      },
    ]);

    const beginCalls = calls.filter((call) => call.path.endsWith("/uploads"));
    expect(beginCalls).toHaveLength(2);
    expect(
      new Headers(beginCalls[0]?.init?.headers).get("Idempotency-Key"),
    ).toMatch(/^[0-9a-f-]{36}$/i);
    expect(
      new Headers(beginCalls[1]?.init?.headers).get("Idempotency-Key"),
    ).toBe(new Headers(beginCalls[0]?.init?.headers).get("Idempotency-Key"));
  });

  it("preserves a failed photo intent while another purpose uploads", async () => {
    const calls: Array<{ context: string; key: string | null }> = [];
    let photoBegins = 0;
    const request: CreativeWorkspaceApi["request"] = async <T>(
      path: string,
      init?: RequestInit,
    ) => {
      if (!path.endsWith("/uploads"))
        throw new Error("Ready replays must not finalize.");
      const body = JSON.parse(String(init?.body)) as { context: string };
      const key = new Headers(init?.headers).get("Idempotency-Key");
      calls.push({ context: body.context, key });
      if (body.context === "product_image" && ++photoBegins === 1)
        throw new TypeError("photo begin response was lost");
      const context = body.context;
      return {
        status: "ready",
        media: readyMedia({
          uploadId: context === "demo_video" ? "video-1" : "photo-1",
          context,
          version: 1,
        }).media,
      } as T;
    };
    const port = fakeWorkspaceApi(request);
    const photo = new File(["image"], "product.png", { type: "image/png" });
    const video = new File(["video"], "demo.mp4", { type: "video/mp4" });
    const signal = () => new AbortController().signal;

    await expect(
      port.uploadFiles({
        workspaceId: "workspace-a",
        generation: 7,
        purpose: "product_image",
        files: [photo],
        signal: signal(),
      }),
    ).rejects.toThrow("UPLOAD_FAILED");
    await expect(
      port.uploadFiles({
        workspaceId: "workspace-a",
        generation: 7,
        purpose: "product_demo",
        files: [video],
        signal: signal(),
      }),
    ).resolves.toHaveLength(1);
    await expect(
      port.uploadFiles({
        workspaceId: "workspace-a",
        generation: 7,
        purpose: "product_image",
        files: [photo],
        signal: signal(),
      }),
    ).resolves.toHaveLength(1);

    const photoKeys = calls
      .filter((call) => call.context === "product_image")
      .map((call) => call.key);
    expect(photoKeys).toHaveLength(2);
    expect(photoKeys[1]).toBe(photoKeys[0]);
  });

  it("uses Creative's demo_video policy for a product demo upload", async () => {
    const requests: Array<{ path: string; init?: RequestInit }> = [];
    const request: CreativeWorkspaceApi["request"] = async <T>(
      path: string,
      init?: RequestInit,
    ) => {
      requests.push({ path, init });
      if (path.endsWith("/uploads")) return sessionFor(5) as T;
      return {
        media: {
          ...readyMedia({
            uploadId: "upload-5",
            context: "demo_video",
            version: 2,
          }).media,
          mimeType: "video/quicktime",
          mediaType: "video",
        },
      } as T;
    };
    vi.stubGlobal(
      "fetch",
      vi.fn(
        async () =>
          new Response(null, {
            status: 200,
            headers: { etag: "demo-part-etag" },
          }),
      ),
    );
    const port = fakeWorkspaceApi(request);

    const result = await port.uploadFiles({
      workspaceId: "workspace-a",
      generation: 7,
      purpose: "product_demo",
      files: [new File(["video"], "demo.mov", { type: "video/quicktime" })],
      signal: new AbortController().signal,
    });

    expect(JSON.parse(String(requests[0]?.init?.body))).toEqual({
      context: "demo_video",
      declaredBytes: 5,
    });
    expect(result).toEqual([
      {
        assetId: "asset-upload-5",
        version: "2",
        name: "demo.mov",
        mimeType: "video/quicktime",
      },
    ]);
  });

  it("maps pronunciation uploads to Creative audio and retains only verified partial success for retry", async () => {
    const creates: number[] = [];
    const finalizeCounts = new Map<string, number>();
    const request: CreativeWorkspaceApi["request"] = async <T>(
      path: string,
      init?: RequestInit,
    ) => {
      if (path.endsWith("/uploads")) {
        const body = JSON.parse(String(init?.body)) as {
          context: string;
          declaredBytes: number;
        };
        expect(body.context).toBe("pronunciation_audio");
        creates.push(body.declaredBytes);
        return sessionFor(body.declaredBytes) as T;
      }
      const uploadId = path.split("/").at(-2) ?? "";
      const count = (finalizeCounts.get(uploadId) ?? 0) + 1;
      finalizeCounts.set(uploadId, count);
      if (uploadId === "upload-5" && count === 1)
        return {
          media: {
            ...readyMedia({
              uploadId,
              context: "pronunciation_audio",
              version: 1,
            }).media,
            status: "validating",
          },
        } as T;
      return readyMedia({
        uploadId,
        context: "pronunciation_audio",
        version: count === 1 ? 3 : 2,
      }) as T;
    };
    vi.stubGlobal(
      "fetch",
      vi.fn(
        async () =>
          new Response(null, {
            status: 200,
            headers: { etag: "audio-part-etag" },
          }),
      ),
    );
    const port = fakeWorkspaceApi(request);
    const signal = new AbortController().signal;
    const files = [
      new File(["one"], "one.wav", { type: "audio/wav" }),
      new File(["two!!"], "two.wav", { type: "audio/wav" }),
    ];

    await expect(
      port.uploadFiles({
        workspaceId: "workspace-a",
        generation: 7,
        purpose: "pronunciation",
        files,
        signal,
      }),
    ).rejects.toThrow(/UPLOAD_FAILED.*not attached/u);
    const retry = await port.uploadFiles({
      workspaceId: "workspace-a",
      generation: 7,
      purpose: "pronunciation",
      files,
      signal,
    });

    expect(creates).toEqual([3, 5, 5]);
    expect(retry.map((asset) => [asset.assetId, asset.version])).toEqual([
      ["asset-upload-3", "3"],
      ["asset-upload-5", "2"],
    ]);
  });

  it("does not start requests for an aborted or stale workspace scope", async () => {
    const request = vi.fn(async <_T>(_path: string, _init?: RequestInit) => {
      throw new Error("Unexpected request");
    }) as CreativeWorkspaceApi["request"];
    const current = { ...startingScope };
    const port = fakeWorkspaceApi(request, () => current);
    const file = new File(["image"], "product.png", { type: "image/png" });
    const controller = new AbortController();
    controller.abort();

    await expect(
      port.uploadFiles({
        workspaceId: "workspace-a",
        generation: 7,
        purpose: "product_image",
        files: [file],
        signal: controller.signal,
      }),
    ).rejects.toMatchObject({ name: "AbortError" });

    controller.abort();
    await expect(
      port.uploadFiles({
        workspaceId: "workspace-a",
        generation: 6,
        purpose: "product_image",
        files: [file],
        signal: new AbortController().signal,
      }),
    ).rejects.toMatchObject({ name: "AbortError" });
    expect(request).not.toHaveBeenCalled();
  });

  it("fences a workspace change between session creation and signed upload", async () => {
    const current = { ...startingScope };
    const request: CreativeWorkspaceApi["request"] = async <T>() => {
      current.generation += 1;
      return sessionFor(5) as T;
    };
    const signedPartFetch = vi.fn();
    vi.stubGlobal("fetch", signedPartFetch);
    const port = fakeWorkspaceApi(request, () => current);
    const progress: Array<{ phase: string; completedFiles: number }> = [];

    await expect(
      port.uploadFiles({
        workspaceId: "workspace-a",
        generation: 7,
        purpose: "product_image",
        files: [new File(["image"], "product.png", { type: "image/png" })],
        signal: new AbortController().signal,
        onProgress: (value) => progress.push(value),
      }),
    ).rejects.toMatchObject({ name: "AbortError" });
    expect(signedPartFetch).not.toHaveBeenCalled();
    expect(
      progress.every(
        (value) => value.phase === "uploading" && value.completedFiles === 0,
      ),
    ).toBe(true);
  });

  it("aborts begin/finalize requests and does not cache a canceled ready result", async () => {
    const requestSignals: AbortSignal[] = [];
    let sessionCount = 0;
    let finalizeCount = 0;
    let resolveFinalizeStarted!: () => void;
    const finalizeStarted = new Promise<void>((resolve) => {
      resolveFinalizeStarted = resolve;
    });
    const request: CreativeWorkspaceApi["request"] = async <T>(
      path: string,
      init?: RequestInit,
    ) => {
      const signal = init?.signal as AbortSignal;
      requestSignals.push(signal);
      if (path.endsWith("/uploads")) {
        sessionCount += 1;
        return sessionFor(5) as T;
      }
      finalizeCount += 1;
      if (finalizeCount === 1) {
        resolveFinalizeStarted();
        return await new Promise<T>((_resolve, reject) => {
          signal.addEventListener(
            "abort",
            () => reject(new DOMException("Canceled finalize", "AbortError")),
            { once: true },
          );
        });
      }
      return readyMedia({
        uploadId: "upload-5",
        context: "product_image",
        version: 9,
      }) as T;
    };
    vi.stubGlobal(
      "fetch",
      vi.fn(
        async () =>
          new Response(null, {
            status: 200,
            headers: { etag: "cancel-etag" },
          }),
      ),
    );
    const port = fakeWorkspaceApi(request);
    const file = new File(["image"], "cancel-me.png", { type: "image/png" });
    const controller = new AbortController();
    const progress: Array<{ phase: string; completedFiles: number }> = [];
    const pending = port.uploadFiles({
      workspaceId: "workspace-a",
      generation: 7,
      purpose: "product_image",
      files: [file],
      signal: controller.signal,
      onProgress: (value) => progress.push(value),
    });
    await finalizeStarted;
    controller.abort();
    await expect(pending).rejects.toMatchObject({ name: "AbortError" });
    expect(requestSignals).toHaveLength(2);
    expect(requestSignals.every((signal) => signal.aborted)).toBe(true);
    expect(progress.every((value) => value.completedFiles === 0)).toBe(true);

    const retry = await port.uploadFiles({
      workspaceId: "workspace-a",
      generation: 7,
      purpose: "product_image",
      files: [file],
      signal: new AbortController().signal,
    });
    expect(sessionCount).toBe(2);
    expect(retry[0]?.version).toBe("9");
  });

  it("surfaces Creative unavailability without returning a ready asset", async () => {
    const request: CreativeWorkspaceApi["request"] = async () => {
      throw Object.assign(new Error("Provider unavailable."), {
        code: "PROVIDER_UNAVAILABLE",
      });
    };
    const signedPartFetch = vi.fn();
    vi.stubGlobal("fetch", signedPartFetch);
    const port = fakeWorkspaceApi(request);

    await expect(
      port.uploadFiles({
        workspaceId: "workspace-a",
        generation: 7,
        purpose: "product_image",
        files: [new File(["image"], "product.png", { type: "image/png" })],
        signal: new AbortController().signal,
      }),
    ).rejects.toThrow(/PROVIDER_UNAVAILABLE.*not attached/u);
    expect(signedPartFetch).not.toHaveBeenCalled();
  });
});
