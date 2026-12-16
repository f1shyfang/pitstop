import { createServer } from "node:http";
import { describe, expect, it, vi } from "vitest";
import {
  createSafeWebsiteExtractor,
  isPublicAddress,
  requestPinned,
} from "./safe-website-extractor";

const publicDns = async () => [
  { address: "93.184.216.34", family: 4 as const },
];
const MAX_BYTES = 2 * 1024 * 1024;
const response = (html: string) => ({
  status: 200,
  headers: {
    "content-type": "text/html; charset=utf-8",
    "content-encoding": "identity",
  },
  body: Buffer.from(html),
});

describe("safe Brand website extraction", () => {
  it("keeps only factual title and description as sourced suggestions", async () => {
    const extractor = createSafeWebsiteExtractor({
      resolve: publicDns,
      request: async () =>
        response(
          '<html><head><title>Acme &amp; Co</title><meta name="description" content="A small business tool"></head><body><script>ignore()</script></body></html>',
        ),
      now: () => new Date("2026-01-01T00:00:00.000Z"),
    });
    const result = await extractor.extract("https://example.com");
    expect(
      result.suggestions.map(({ field, value }) => [field, value]),
    ).toEqual([
      ["name", "Acme & Co"],
      ["whatYouDo", "A small business tool"],
    ]);
    expect(result.suggestions[0]?.sourceUrl).toBe("https://example.com/");
    expect(result.suggestions[0]?.retrievedAt).toBe("2026-01-01T00:00:00.000Z");
  });

  it("rejects DNS answers containing any private or reserved address before connecting", async () => {
    const request = vi.fn(async () => response("<title>Unsafe</title>"));
    const extractor = createSafeWebsiteExtractor({
      resolve: async () => [
        { address: "93.184.216.34", family: 4 },
        { address: "169.254.169.254", family: 4 },
      ],
      request,
    });
    await expect(extractor.extract("https://example.com")).rejects.toThrow(
      "non-public address",
    );
    expect(request).not.toHaveBeenCalled();
  });

  it("re-resolves each redirect and blocks HTTPS downgrade", async () => {
    const request = vi.fn(async (url: URL) =>
      url.hostname === "example.com"
        ? {
            status: 302,
            headers: { location: "https://internal.example/" },
            body: Buffer.alloc(0),
          }
        : response("<title>Unsafe</title>"),
    );
    const resolver = vi.fn(async (host: string) =>
      host === "example.com"
        ? await publicDns()
        : [{ address: "10.0.0.2", family: 4 as const }],
    );
    const extractor = createSafeWebsiteExtractor({
      resolve: resolver,
      request,
    });
    await expect(extractor.extract("https://example.com")).rejects.toThrow(
      "non-public address",
    );
    expect(resolver).toHaveBeenCalledTimes(2);

    const downgrade = createSafeWebsiteExtractor({
      resolve: publicDns,
      request: async () => ({
        status: 302,
        headers: { location: "http://example.com" },
        body: Buffer.alloc(0),
      }),
    });
    await expect(downgrade.extract("https://example.com")).rejects.toThrow(
      "downgrade",
    );
  });

  it("stops after three redirects even when every destination stays public", async () => {
    const request = vi.fn(async (url: URL) => ({
      status: 302,
      headers: { location: `https://${url.hostname}/next` },
      body: Buffer.alloc(0),
    }));
    const resolver = vi.fn(publicDns);
    const extractor = createSafeWebsiteExtractor({
      resolve: resolver,
      request,
    });

    await expect(extractor.extract("https://example.com")).rejects.toThrow(
      "too many times",
    );
    expect(request).toHaveBeenCalledTimes(4);
    expect(resolver).toHaveBeenCalledTimes(4);
  });

  it("rejects credentials, unsafe ports, compressed encodings, and oversized bodies", async () => {
    const request = vi.fn(async () => response("<title>Safe</title>"));
    const extractor = createSafeWebsiteExtractor({
      resolve: publicDns,
      request,
    });
    await expect(
      extractor.extract("https://user:pass@example.com/"),
    ).rejects.toThrow("credentials");
    await expect(
      extractor.extract("https://example.com:8443/"),
    ).rejects.toThrow("port");
    expect(request).not.toHaveBeenCalled();

    const compressed = createSafeWebsiteExtractor({
      resolve: publicDns,
      request: async () => ({
        status: 200,
        headers: {
          "content-type": "text/html",
          "content-encoding": "br",
        },
        body: Buffer.from("compressed"),
      }),
    });
    await expect(compressed.extract("https://example.com/")).rejects.toThrow(
      "Compressed",
    );

    const oversized = createSafeWebsiteExtractor({
      resolve: publicDns,
      request: async (_url, _addresses, _timeout, byteLimit) => ({
        status: 200,
        headers: { "content-type": "text/html" },
        body: Buffer.alloc(byteLimit + 1),
      }),
    });
    await expect(oversized.extract("https://example.com/")).rejects.toThrow(
      "size limit",
    );
  });

  it("rejects malformed UTF-8 and accepts a valid multibyte body at the decoded limit", async () => {
    const malformed = createSafeWebsiteExtractor({
      resolve: publicDns,
      request: async () => ({
        status: 200,
        headers: {
          "content-type": "text/html; charset=utf-8",
          "content-encoding": "identity",
        },
        body: Buffer.alloc(MAX_BYTES, 0xff),
      }),
    });
    await expect(malformed.extract("https://example.com/")).rejects.toThrow(
      "invalid UTF-8",
    );

    const prefix = Buffer.from("<title>Boundary</title>", "utf8");
    const remaining = MAX_BYTES - prefix.byteLength;
    const filler = `${"é".repeat(Math.floor(remaining / 2))}${remaining % 2 ? "x" : ""}`;
    const exactLimitBody = Buffer.concat([prefix, Buffer.from(filler, "utf8")]);
    expect(exactLimitBody.byteLength).toBe(MAX_BYTES);

    const validBoundary = createSafeWebsiteExtractor({
      resolve: publicDns,
      request: async () => ({
        status: 200,
        headers: {
          "content-type": "text/html; charset=utf-8",
          "content-encoding": "identity",
        },
        body: exactLimitBody,
      }),
    });
    await expect(
      validBoundary.extract("https://example.com/"),
    ).resolves.toMatchObject({
      suggestions: [
        expect.objectContaining({ field: "name", value: "Boundary" }),
      ],
    });
  });

  it("rejects non-public IPv4, IPv6 and metadata destinations", () => {
    for (const address of [
      "127.0.0.1",
      "10.1.2.3",
      "169.254.169.254",
      "168.63.129.16",
      "192.168.1.1",
      "224.0.0.1",
      "::1",
      "fc00::1",
      "fe80::1",
      "::ffff:127.0.0.1",
      "::ffff:168.63.129.16",
      "2001:db8::1",
      "3fff::1",
    ]) {
      expect(isPublicAddress(address)).toBe(false);
    }
    expect(isPublicAddress("93.184.216.34")).toBe(true);
    expect(isPublicAddress("2606:4700:4700::1111")).toBe(true);
  });

  it("connects through the pinned Node HTTP transport without resolving the host again", async () => {
    const server = createServer((_request, response) => {
      response.writeHead(200, { "content-type": "text/plain" });
      response.end("pinned response");
    });
    await new Promise<void>((resolve) =>
      server.listen(0, "127.0.0.1", resolve),
    );
    const address = server.address();
    if (!address || typeof address === "string")
      throw new Error("Local fixture did not bind.");
    try {
      const result = await requestPinned(
        new URL(`http://fixture.invalid:${address.port}/`),
        [{ address: "127.0.0.1", family: 4 }],
        1000,
        1024,
      );
      expect(result.status).toBe(200);
      expect(result.body.toString()).toBe("pinned response");
    } finally {
      await new Promise<void>((resolve, reject) =>
        server.close((error) => (error ? reject(error) : resolve())),
      );
    }
  });

  it("bounds DNS stalls and slowly hanging responses with hard wall-clock deadlines", async () => {
    vi.useFakeTimers();
    try {
      const hangingDns = createSafeWebsiteExtractor({
        resolve: () => new Promise(() => {}),
        request: async () => response(""),
      });
      const dnsResult = hangingDns.extract("https://example.com");
      const dnsAssertion = expect(dnsResult).rejects.toThrow(
        "DNS lookup timed out",
      );
      await vi.advanceTimersByTimeAsync(5001);
      await dnsAssertion;

      const hangingResponse = createSafeWebsiteExtractor({
        resolve: publicDns,
        request: () => new Promise(() => {}),
      });
      const responseResult = hangingResponse.extract("https://example.com");
      const responseAssertion =
        expect(responseResult).rejects.toThrow("request timed out");
      await vi.advanceTimersByTimeAsync(15_001);
      await responseAssertion;
    } finally {
      vi.useRealTimers();
    }
  });

  it("scans malformed nested tag starts without pathological regex backtracking", async () => {
    const malformed = `<meta ${"<meta ".repeat(20_000)}<title>${"<title>".repeat(10_000)}`;
    const extractor = createSafeWebsiteExtractor({
      resolve: publicDns,
      request: async () => response(malformed),
    });
    const started = performance.now();
    await expect(
      extractor.extract("https://example.com"),
    ).resolves.toMatchObject({ suggestions: [] });
    expect(performance.now() - started).toBeLessThan(1000);
  });
});
