import { CreateMultipartUploadCommand, S3Client } from "@aws-sdk/client-s3";
import { afterEach, describe, expect, it, vi } from "vitest";
import { uploadCreativeMedia } from "../../client/media-upload";
import type { CreativeWorkspaceApi } from "../../client/workspace-scope";
import { createS3PrivateMediaStorage } from "./s3-private-storage";

const workspaceId = "10000000-0000-4000-8000-000000000001";
const uploadId = "20000000-0000-4000-8000-000000000002";
const partSize = 8_388_608;

afterEach(() => vi.unstubAllGlobals());

describe("R2 browser multipart contract", () => {
  it("uploads exact Blob parts with a long provider token and browser-safe headers", async () => {
    const client = new S3Client({
      region: "auto",
      endpoint: "https://account.r2.example.test",
      forcePathStyle: true,
      credentials: { accessKeyId: "test", secretAccessKey: "secret" },
      requestChecksumCalculation: "WHEN_REQUIRED",
      responseChecksumValidation: "WHEN_REQUIRED",
    });
    const send = vi.fn(async (command: unknown) => {
      if (command instanceof CreateMultipartUploadCommand)
        return { UploadId: "r".repeat(343) };
      throw new Error("Unexpected S3 request.");
    });
    Object.assign(client, { send });
    const storage = createS3PrivateMediaStorage({
      provider: "r2",
      endpoint: "https://account.r2.example.test",
      bucket: "private-bucket",
      region: "auto",
      sessionSecret: "s".repeat(32),
      client,
    });
    const session = await storage.begin({
      workspaceId,
      uploadId,
      context: "library",
      declaredBytes: partSize + 17,
      expiresAt: new Date(Date.now() + 60_000),
    });
    const browserSession = {
      uploadId,
      uploadToken: session.uploadToken,
      storageOrigin: session.storageOrigin,
      partSize: session.partSize,
      expectedParts: session.expectedParts,
      parts: session.parts,
      expiresAt: new Date(Date.now() + 60_000).toISOString(),
    };
    expect(browserSession.uploadToken.length).toBeGreaterThan(1_024);
    expect(browserSession.uploadToken.length).toBeLessThanOrEqual(4_096);
    expect(session.parts.map((part) => part.headers)).toEqual([
      { "Content-Type": "application/octet-stream" },
      { "Content-Type": "application/octet-stream" },
    ]);
    expect(
      session.parts.map((part) =>
        new URL(part.url).searchParams.get("X-Amz-SignedHeaders"),
      ),
    ).toEqual(["content-length;host", "content-length;host"]);

    const putRequests: { init: RequestInit; size: number }[] = [];
    vi.stubGlobal(
      "fetch",
      vi.fn(async (_url: string, init: RequestInit) => {
        const body = init.body as Blob;
        putRequests.push({ init, size: body.size });
        return new Response(null, { status: 200, headers: { etag: '"ok"' } });
      }),
    );
    let finalizedToken: string | undefined;
    const api: CreativeWorkspaceApi = {
      async request<T>(path: string, init?: RequestInit) {
        if (path.endsWith("/uploads")) return browserSession as T;
        finalizedToken = (
          JSON.parse(String(init?.body)) as { uploadToken: string }
        ).uploadToken;
        return {
          media: {
            id: uploadId,
            context: "library",
            mimeType: "image/png",
            bytes: partSize + 17,
            mediaType: "image",
            status: "ready",
            version: 1,
          },
        } as T;
      },
    };
    const file = new File([new Uint8Array(partSize + 17)], "fixture.png", {
      type: "image/png",
    });

    await uploadCreativeMedia(api, file, "library");

    expect(putRequests.map(({ size }) => size)).toEqual([partSize, 17]);
    expect(finalizedToken).toBe(session.uploadToken);
    expect(
      putRequests.every(
        ({ init }) =>
          !Object.keys(init.headers as Record<string, string>).some(
            (key) => key.toLowerCase() === "content-length",
          ) &&
          init.credentials === "omit" &&
          init.redirect === "error",
      ),
    ).toBe(true);
  });

  it("rejects oversized tokens before PUT while retaining origin and header guards", async () => {
    const validPart = {
      partNumber: 1,
      url: "https://storage.example.test/upload?part=1",
      headers: { "Content-Type": "application/octet-stream" },
    };
    const valid = {
      uploadId,
      uploadToken: "t".repeat(32),
      storageOrigin: "https://storage.example.test",
      partSize,
      expectedParts: 1,
      parts: [validPart],
      expiresAt: new Date(Date.now() + 60_000).toISOString(),
    };
    const fetchMock = vi.fn(async () => new Response(null, { status: 200 }));
    vi.stubGlobal("fetch", fetchMock);
    const file = new File([new Uint8Array(175)], "fixture.png", {
      type: "image/png",
    });
    type BrowserSession = Omit<typeof valid, "parts"> & {
      parts: Array<{
        partNumber: number;
        url: string;
        headers: Record<string, string>;
      }>;
    };
    const apiFor = (session: BrowserSession): CreativeWorkspaceApi => ({
      async request<T>(path: string) {
        if (path.endsWith("/uploads")) return session as T;
        return { media: { status: "ready", version: 1, id: uploadId } } as T;
      },
    });

    await expect(
      uploadCreativeMedia(
        apiFor({ ...valid, uploadToken: "t".repeat(4_097) }),
        file,
        "library",
      ),
    ).rejects.toThrow("secure multipart upload session is invalid");
    expect(fetchMock).not.toHaveBeenCalled();

    await expect(
      uploadCreativeMedia(
        apiFor({
          ...valid,
          parts: [
            {
              ...validPart,
              url: "https://foreign.example.test/upload?part=1",
            },
          ],
        }),
        file,
        "library",
      ),
    ).rejects.toThrow("secure multipart upload destination is invalid");
    await expect(
      uploadCreativeMedia(
        apiFor({
          ...valid,
          parts: [
            {
              ...validPart,
              headers: {
                ...validPart.headers,
                Authorization: "Bearer unsafe",
              } as Record<string, string>,
            },
          ],
        }),
        file,
        "library",
      ),
    ).rejects.toThrow("secure multipart upload destination is invalid");
    expect(fetchMock).not.toHaveBeenCalled();
  });
});
