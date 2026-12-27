import { randomUUID } from "node:crypto";
import { afterEach, describe, expect, it, vi } from "vitest";
import {
  brandEventSchema,
  createBrandEmitter,
  reportBrandMutation,
} from "./telemetry";

afterEach(() => vi.restoreAllMocks());
const committed = {
  event: "save_committed",
  operation: "profile.updated",
  requestId: randomUUID(),
  eventId: "a".repeat(64),
  revision: 1,
} as const;

describe("Brand operational outcomes", () => {
  it("rejects extra fields, nested secrets, raw identifiers and unknown operation names", () => {
    const sink = vi.fn();
    const emit = createBrandEmitter(sink);
    for (const unsafe of [
      { error: { cause: { token: "token", url: "https://secret.example/" } } },
      { requestId: "https://secret.example/" },
      { operation: "profile.updated.secret" },
      { eventId: randomUUID() },
      { revision: -1 },
      { correctionCount: { secret: "token" } },
    ]) {
      const candidate = { ...committed, ...unsafe };
      expect(brandEventSchema.safeParse(candidate).success).toBe(false);
      emit(candidate as typeof committed);
    }
    expect(sink).not.toHaveBeenCalled();
  });
  it("drops duplicate command events for 24 hours independent of request IDs", () => {
    let now = 0;
    const sink = vi.fn();
    const emit = createBrandEmitter(sink, () => now);
    emit(committed);
    now = 86_399_999;
    emit({ ...committed, requestId: randomUUID() });
    expect(sink).toHaveBeenCalledOnce();
    now++;
    emit(committed);
    expect(sink).toHaveBeenCalledTimes(2);
  });
  it("isolates thrown and rejected sinks without sending their errors to fallback logs", async () => {
    const error = vi.spyOn(console, "error");
    const sink = vi
      .fn()
      .mockImplementationOnce(() => {
        throw new Error("secret");
      })
      .mockRejectedValueOnce(new Error("secret"));
    const emit = createBrandEmitter(sink);
    emit(committed);
    emit({ event: "refresh_queue_unavailable" });
    await Promise.resolve();
    expect(sink).toHaveBeenCalledTimes(2);
    expect(error).not.toHaveBeenCalled();
  });
  it("correlates only matching command scopes, and keeps association failures separate", () => {
    const info = vi.spyOn(console, "info").mockImplementation(() => {});
    const key = randomUUID();
    const request = new Request("https://brand.test/api/brand/private/media", {
      method: "POST",
      headers: { "idempotency-key": key },
    });
    const receipt = {
      actorId: randomUUID(),
      workspaceId: randomUUID(),
      value: {
        replayed: false,
        revision: 2,
        result: { secret: "raw private data" },
      },
    };
    reportBrandMutation(
      "media.updated",
      request,
      new Response(null, { status: 503 }),
      1,
    );
    for (const mutation of [
      receipt,
      receipt,
      { ...receipt, actorId: randomUUID() },
      { ...receipt, workspaceId: randomUUID() },
    ]) {
      reportBrandMutation(
        "media.updated",
        request,
        new Response(),
        1,
        mutation,
      );
    }
    const logs = info.mock.calls.map(([s]) => JSON.parse(s));
    expect(logs[0]).toMatchObject({
      event: "request",
      status: 503,
      outcome: "unavailable",
    });
    expect(logs.filter((row) => row.event === "request")).toHaveLength(5);
    const logical = logs.filter((row) => row.event === "media_associated");
    expect(logical).toHaveLength(3);
    expect(new Set(logical.map((row) => row.eventId)).size).toBe(3);
    for (const secret of [key, receipt.actorId, receipt.workspaceId, "private"])
      expect(JSON.stringify(logs)).not.toContain(secret);
  });
});
