import { describe, expect, it, vi } from "vitest";
import { readReplicateResponse } from "./replicate-response";

describe("readReplicateResponse", () => {
  it("rejects malformed JSON", async () => {
    const response = new Response('{"id":');
    expect(await readReplicateResponse(response, 64)).toBeUndefined();
  });

  it.each(["null", "[]", '"text"', "42", "true"])(
    "rejects non-object JSON %s",
    async (json) => {
      const response = new Response(json);
      expect(await readReplicateResponse(response, 64)).toBeUndefined();
    },
  );

  it("rejects an oversized declared content length", async () => {
    const response = new Response("{}", { headers: { "content-length": "3" } });
    expect(await readReplicateResponse(response, 2)).toBeUndefined();
  });

  it("accepts exactly the byte budget with a UTF-8 character split across chunks", async () => {
    const bytes = new TextEncoder().encode('{"id":"é"}');
    const body = new ReadableStream<Uint8Array>({
      start(controller) {
        controller.enqueue(bytes.slice(0, -3));
        controller.enqueue(bytes.slice(-3));
        controller.close();
      },
    });
    const response = new Response(body, {
      headers: { "content-length": String(bytes.byteLength) },
    });

    expect(await readReplicateResponse(response, bytes.byteLength)).toEqual({
      id: "é",
    });
  });

  it("cancels the stream when cumulative bytes exceed the budget", async () => {
    const first = new TextEncoder().encode('{"id":"é"');
    const cancel = vi.fn();
    const body = new ReadableStream<Uint8Array>({
      start(controller) {
        controller.enqueue(first);
        controller.enqueue(new TextEncoder().encode("}"));
      },
      cancel,
    });

    const response = new Response(body);
    expect(
      await readReplicateResponse(response, first.byteLength),
    ).toBeUndefined();
    expect(cancel).toHaveBeenCalledOnce();
  });
});
