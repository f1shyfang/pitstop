import { describe, expect, it } from "vitest";
import { z } from "zod";
import { readJson } from "./validation";

function requestWithBody(body: ReadableStream<Uint8Array>) {
  return new Request("https://app.test/api/identity", {
    method: "POST",
    headers: { "content-type": "application/json" },
    body,
    duplex: "half",
  } as RequestInit);
}

describe("bounded JSON request reader", () => {
  it("parses JSON split across streamed chunks", async () => {
    const encoder = new TextEncoder();
    const response = await readJson(
      requestWithBody(
        new ReadableStream({
          start(controller) {
            controller.enqueue(encoder.encode('{"ok":'));
            controller.enqueue(encoder.encode("true}"));
            controller.close();
          },
        }),
      ),
      z.object({ ok: z.boolean() }),
    );
    expect(response).toEqual({ ok: true });
  });

  it("cancels a chunked body as soon as it crosses 16 KiB", async () => {
    let cancelled = false;
    let chunksRead = 0;
    const body = new ReadableStream<Uint8Array>({
      pull(controller) {
        chunksRead++;
        controller.enqueue(new Uint8Array(10_000));
      },
      cancel() {
        cancelled = true;
      },
    });
    await expect(
      readJson(requestWithBody(body), z.object({ ok: z.boolean() })),
    ).rejects.toMatchObject({ status: 413 });
    expect(cancelled).toBe(true);
    expect(chunksRead).toBeLessThanOrEqual(2);
  });

  it("enforces a per-call UTF-8 byte limit for declared and streamed bodies", async () => {
    const exact = `{"ok":true}${" ".repeat(1024 - 11)}`;
    await expect(
      readJson(
        new Request("https://app.test/api/identity", {
          method: "POST",
          headers: {
            "content-type": "application/json",
            "content-length": "1024",
          },
          body: exact,
        }),
        z.object({ ok: z.boolean() }),
        { maxBytes: 1024 },
      ),
    ).resolves.toEqual({ ok: true });
    await expect(
      readJson(
        new Request("https://app.test/api/identity", {
          method: "POST",
          headers: {
            "content-type": "application/json",
            "content-length": "1025",
          },
          body: exact,
        }),
        z.object({ ok: z.boolean() }),
        { maxBytes: 1024 },
      ),
    ).rejects.toMatchObject({ status: 413 });

    const bytes = new TextEncoder().encode(`{"ok":true}${" ".repeat(1012)}é`);
    expect(bytes.byteLength).toBe(1025);
    const stream = new ReadableStream<Uint8Array>({
      start(controller) {
        controller.enqueue(bytes.slice(0, 1024));
        controller.enqueue(bytes.slice(1024));
        controller.close();
      },
    });
    await expect(
      readJson(requestWithBody(stream), z.object({ ok: z.boolean() }), {
        maxBytes: 1024,
      }),
    ).rejects.toMatchObject({ status: 413 });
  });

  it("rejects invalid per-call limits and retains the 16 KiB default", async () => {
    await expect(
      readJson(
        requestWithBody(
          new ReadableStream({
            start(c) {
              c.enqueue(new Uint8Array([123, 125]));
              c.close();
            },
          }),
        ),
        z.object({}),
        { maxBytes: 0 },
      ),
    ).rejects.toMatchObject({ status: 400 });
    expect(
      await readJson(
        requestWithBody(
          new ReadableStream({
            start(c) {
              c.enqueue(new TextEncoder().encode("{}"));
              c.close();
            },
          }),
        ),
        z.object({}),
      ),
    ).toEqual({});
  });
});
