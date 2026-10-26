import { afterEach, describe, expect, it } from "vitest";
import { IdentityError } from "./errors";
import {
  guardBinaryMutation,
  guardMutation,
  identityRoute,
  readBinaryBody,
} from "./route";

const priorOrigin = process.env.APP_ORIGIN;
afterEach(() => {
  if (priorOrigin === undefined) delete process.env.APP_ORIGIN;
  else process.env.APP_ORIGIN = priorOrigin;
});
describe("identity route boundary", () => {
  it("returns the stable success envelope and private no-store headers", async () => {
    const response = await identityRoute(async () => ({ ok: true }))(
      new Request("https://app.test/api/identity/me"),
    );
    expect(response.status).toBe(200);
    expect(response.headers.get("cache-control")).toBe("private, no-store");
    expect(await response.json()).toMatchObject({
      data: { ok: true },
      meta: { requestId: expect.any(String) },
    });
  });
  it("sanitizes typed errors without leaking arbitrary exception messages", async () => {
    const typed = await identityRoute(async () => {
      throw new IdentityError("FORBIDDEN", "No access.");
    })(new Request("https://app.test/api"));
    expect(typed.status).toBe(403);
    expect(await typed.json()).toMatchObject({
      error: { code: "FORBIDDEN", message: "No access." },
    });
    const unexpected = await identityRoute(async () => {
      throw new Error("postgres://secret");
    })(new Request("https://app.test/api"));
    expect(unexpected.status).toBe(500);
    expect(await unexpected.json()).toMatchObject({
      error: {
        code: "INTERNAL_ERROR",
        message: "The request could not be completed.",
      },
    });
  });
  it("requires the configured exact origin and rejects cross-site mutations", () => {
    process.env.APP_ORIGIN = "https://slowlane.example";
    const req = (origin: string, site = "same-origin") =>
      new Request("https://slowlane.example/api/identity", {
        method: "POST",
        headers: {
          origin,
          "sec-fetch-site": site,
          "content-type": "application/json",
        },
      });
    expect(() => guardMutation(req("https://slowlane.example"))).not.toThrow();
    expect(() => guardMutation(req("https://attacker.example"))).toThrowError(
      IdentityError,
    );
    expect(() =>
      guardMutation(req("https://slowlane.example", "cross-site")),
    ).toThrowError(IdentityError);
  });

  it("keeps the 16 KiB JSON default and supports an explicit safe limit", () => {
    process.env.APP_ORIGIN = "https://slowlane.example";
    const request = (length: number) =>
      new Request("https://slowlane.example/api/identity", {
        method: "POST",
        headers: {
          origin: "https://slowlane.example",
          "sec-fetch-site": "same-origin",
          "content-type": "application/json",
          "content-length": String(length),
        },
      });

    expect(() => guardMutation(request(16_384))).not.toThrow();
    expect(() => guardMutation(request(16_385))).toThrowError(IdentityError);
    expect(() =>
      guardMutation(request(65_536), { maxBytes: 65_536 }),
    ).not.toThrow();
    expect(() =>
      guardMutation(request(65_537), { maxBytes: 65_536 }),
    ).toThrowError(IdentityError);
    expect(() => guardMutation(request(1), { maxBytes: 0 })).toThrowError(
      IdentityError,
    );
  });

  it("shares origin checks and streams bounded binary mutations", async () => {
    process.env.APP_ORIGIN = "https://slowlane.example";
    const headers = {
      origin: "https://slowlane.example",
      "sec-fetch-site": "same-origin",
      "content-type": "application/octet-stream",
    };
    const request = (body: ReadableStream<Uint8Array>) =>
      new Request("https://slowlane.example/api/upload", {
        method: "POST",
        headers,
        body,
        duplex: "half",
      } as RequestInit);
    guardBinaryMutation(
      request(
        new ReadableStream({
          start(c) {
            c.enqueue(new Uint8Array([1]));
            c.close();
          },
        }),
      ),
      {
        contentType: "application/octet-stream",
        maxBytes: 8,
      },
    );
    expect(
      await readBinaryBody(
        request(
          new ReadableStream({
            start(controller) {
              controller.enqueue(new Uint8Array([1, 2]));
              controller.enqueue(new Uint8Array([3]));
              controller.close();
            },
          }),
        ),
        { contentType: "application/octet-stream", maxBytes: 8 },
      ),
    ).toEqual(new Uint8Array([1, 2, 3]));
    expect(() =>
      guardBinaryMutation(
        new Request("https://slowlane.example/api/upload", {
          method: "POST",
          headers: { ...headers, origin: "https://attacker.example" },
          body: new Uint8Array([1]),
        }),
        { contentType: "application/octet-stream", maxBytes: 8 },
      ),
    ).toThrowError(IdentityError);

    let cancelled = false;
    const oversized = new ReadableStream<Uint8Array>({
      pull(controller) {
        controller.enqueue(new Uint8Array([1, 2]));
      },
      cancel() {
        cancelled = true;
      },
    });
    await expect(
      readBinaryBody(request(oversized), {
        contentType: "application/octet-stream",
        maxBytes: 1,
      }),
    ).rejects.toMatchObject({ status: 413 });
    expect(cancelled).toBe(true);
    expect(() =>
      guardBinaryMutation(
        request(
          new ReadableStream({
            start(c) {
              c.close();
            },
          }),
        ),
        {
          contentType: "application/json",
          maxBytes: 8,
        },
      ),
    ).toThrowError(IdentityError);
  });
});

