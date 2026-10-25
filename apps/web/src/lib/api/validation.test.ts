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
});
