import type { DatasetService } from "@repo/datasets-infrastructure";
import { describe, expect, it, vi } from "vitest";
import { createDatasetHandler } from "./handler";

describe("dataset HTTP boundary", () => {
  it("routes buffered answers with authentication, cancellation and private caching", async () => {
    const answer = vi.fn(async () => ({
      status: "insufficient_evidence",
      statements: [],
      sources: [],
    }));
    const handle = createDatasetHandler({
      service: () => ({ answer }) as unknown as DatasetService,
      user: async () => "user_test",
    });
    const request = new Request("https://app.test/api/datasets/answers", {
      method: "POST",
      headers: { origin: "https://app.test" },
      body: JSON.stringify({ question: "writing" }),
    });
    const response = await handle(request, ["answers"]);
    expect(response.status).toBe(200);
    expect(response.headers.get("Cache-Control")).toBe("private, no-store");
    expect(answer).toHaveBeenCalledWith(
      "user_test",
      { question: "writing" },
      request.signal,
    );
  });
  it("authenticates before resolving the service or database", async () => {
    const service = vi.fn();
    const handle = createDatasetHandler({ service, user: async () => null });
    const response = await handle(
      new Request("https://app.test/api/datasets/workspaces"),
      ["workspaces"],
    );
    expect(response.status).toBe(401);
    expect(service).not.toHaveBeenCalled();
  });
  it("rejects cross-origin mutation before any database access", async () => {
    const service = vi.fn();
    const handle = createDatasetHandler({
      service,
      user: async () => "user_test",
    });
    const response = await handle(
      new Request("https://app.test/api/datasets/recordings", {
        method: "POST",
        headers: { origin: "https://evil.test" },
      }),
      ["recordings"],
    );
    expect(response.status).toBe(403);
    expect(service).not.toHaveBeenCalled();
  });
  it("reports malformed JSON without leaking errors", async () => {
    const handle = createDatasetHandler({
      service: () => ({}) as DatasetService,
      user: async () => "user_test",
    });
    const response = await handle(
      new Request("https://app.test/api/datasets/recordings", {
        method: "POST",
        headers: { origin: "https://app.test" },
        body: "{",
      }),
      ["recordings"],
    );
    expect(response.status).toBe(400);
    expect((await response.json()).error.code).toBe("INVALID_JSON");
  });
});
