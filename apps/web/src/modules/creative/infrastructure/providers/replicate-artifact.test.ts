import { describe, expect, it, vi } from "vitest";
import { downloadReplicateArtifact } from "./replicate-artifact";

describe("Replicate artifact download", () => {
  it("downloads only from Replicate's documented output host and applies bearer auth", async () => {
    const fetchImpl = vi.fn<typeof fetch>().mockResolvedValue(
      new Response(new Uint8Array([1, 2, 3]), {
        headers: { "content-type": "image/png" },
      }),
    );

    const result = await downloadReplicateArtifact({
      url: "https://abc.replicate.delivery/files/result.png?signature=private",
      token: "test-token",
      fetch: fetchImpl,
      timeoutMs: 2_000,
    });

    expect([...result.bytes]).toEqual([1, 2, 3]);
    expect(result.contentType).toBe("image/png");
    const [url, init] = fetchImpl.mock.calls[0] ?? [];
    expect(url).toBe(
      "https://abc.replicate.delivery/files/result.png?signature=private",
    );
    expect(init?.redirect).toBe("error");
    expect(new Headers(init?.headers).get("authorization")).toBe(
      "Bearer test-token",
    );
  });

  it("rejects arbitrary hosts and redirects before fetching", async () => {
    const fetchImpl = vi.fn<typeof fetch>();

    await expect(
      downloadReplicateArtifact({
        url: "https://replicate.delivery.attacker.invalid/file",
        token: "test-token",
        fetch: fetchImpl,
        timeoutMs: 2_000,
      }),
    ).rejects.toThrow("PROVIDER_OUTPUT_URL_NOT_ALLOWED");
    expect(fetchImpl).not.toHaveBeenCalled();
  });

  it("bounds artifact downloads by content length and streamed bytes", async () => {
    const largeByHeader = vi.fn<typeof fetch>().mockResolvedValue(
      new Response(new Uint8Array([1, 2, 3]), {
        headers: { "content-length": "3" },
      }),
    );
    await expect(
      downloadReplicateArtifact({
        url: "https://replicate.delivery/files/result.bin",
        token: "token",
        fetch: largeByHeader,
        timeoutMs: 2_000,
        maxBytes: 2,
      }),
    ).rejects.toThrow("PROVIDER_OUTPUT_TOO_LARGE");

    const chunked = vi
      .fn<typeof fetch>()
      .mockResolvedValue(new Response(new Uint8Array([1, 2, 3])));
    await expect(
      downloadReplicateArtifact({
        url: "https://replicate.delivery/files/result.bin",
        token: "token",
        fetch: chunked,
        timeoutMs: 2_000,
        maxBytes: 2,
      }),
    ).rejects.toThrow("PROVIDER_OUTPUT_TOO_LARGE");
  });
});
