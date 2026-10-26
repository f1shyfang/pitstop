import { describe, expect, it } from "vitest";
import { MAX_JSON_BODY_BYTES, readJson } from "./http";

function requestWithChunks(chunks: Uint8Array[]): Request {
  let index = 0;
  const body = new ReadableStream<Uint8Array>({
    pull(controller) {
      const chunk = chunks[index++];
      if (chunk) controller.enqueue(chunk);
      else controller.close();
    },
  });
  return new Request("https://brand.test/api", {
    method: "POST",
    body,
    duplex: "half",
  } as RequestInit);
}

function split(bytes: Uint8Array, chunkSize: number): Uint8Array[] {
  const chunks: Uint8Array[] = [];
  for (let offset = 0; offset < bytes.byteLength; offset += chunkSize)
    chunks.push(bytes.slice(offset, offset + chunkSize));
  return chunks;
}

describe("Brand JSON request reader", () => {
  it("accepts a valid UTF-8 body at exactly 64 KiB across stream chunks", async () => {
    const json = JSON.stringify("é".repeat((MAX_JSON_BODY_BYTES - 2) / 2));
    const bytes = new TextEncoder().encode(json);
    expect(bytes.byteLength).toBe(MAX_JSON_BODY_BYTES);

    await expect(readJson(requestWithChunks(split(bytes, 8191)))).resolves.toBe(
      "é".repeat((MAX_JSON_BODY_BYTES - 2) / 2),
    );
  });

  it("rejects and cancels a streamed body as soon as it exceeds 64 KiB", async () => {
    let cancelled = false;
    const bytes = new TextEncoder().encode(
      JSON.stringify("a".repeat(MAX_JSON_BODY_BYTES - 1)),
    );
    expect(bytes.byteLength).toBe(MAX_JSON_BODY_BYTES + 1);
    const body = new ReadableStream<Uint8Array>({
      start(controller) {
        controller.enqueue(bytes);
      },
      cancel() {
        cancelled = true;
      },
    });
    const request = new Request("https://brand.test/api", {
      method: "POST",
      body,
      duplex: "half",
    } as RequestInit);

    await expect(
      readJson(request),
    ).rejects.toMatchObject({
      code: "validation",
      status: 413,
      message: "JSON body exceeds the 64 KiB limit.",
    });
    expect(cancelled).toBe(true);
  });

  it("rejects invalid UTF-8 and malformed JSON with a validation error", async () => {
    await expect(
      readJson(requestWithChunks([new Uint8Array([0x22, 0xff, 0x22])])),
    ).rejects.toMatchObject({ code: "validation", status: 400 });
    await expect(
      readJson(requestWithChunks([new TextEncoder().encode("{")])),
    ).rejects.toMatchObject({ code: "validation", status: 400 });
  });
});
