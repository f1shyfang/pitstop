import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

const runner = vi.hoisted(() => ({ run: vi.fn() }));
vi.mock("@/modules/identity/application/run-deliveries", () => ({
  runInvitationDeliveries: runner.run,
}));

import { POST } from "./route";

const token = "identity-runner-route-test-token-0123456789";
function request(body: BodyInit, headers: Record<string, string> = {}) {
  return new Request(
    "https://internal.test/api/internal/jobs/identity-invitations/run",
    {
      method: "POST",
      headers: {
        authorization: `Bearer ${token}`,
        "content-type": "application/json",
        ...headers,
      },
      body,
      ...(body instanceof ReadableStream ? { duplex: "half" } : {}),
    } as RequestInit,
  );
}

describe("Identity internal invitation runner route", () => {
  const previousToken = process.env.INTERNAL_JOB_TOKEN;
  const previousScopes = process.env.INTERNAL_JOB_SCOPES;
  beforeEach(() => {
    process.env.INTERNAL_JOB_TOKEN = token;
    process.env.INTERNAL_JOB_SCOPES = "identity.jobs.run";
    runner.run
      .mockReset()
      .mockResolvedValue({
        claimed: 0,
        accepted: 0,
        failed: 0,
        unknown: 0,
        cancelled: 0,
        remaining: false,
      });
  });
  afterEach(() => {
    if (previousToken === undefined) delete process.env.INTERNAL_JOB_TOKEN;
    else process.env.INTERNAL_JOB_TOKEN = previousToken;
    if (previousScopes === undefined) delete process.env.INTERNAL_JOB_SCOPES;
    else process.env.INTERNAL_JOB_SCOPES = previousScopes;
  });

  it("accepts an exactly 1 KiB body and forwards the limit", async () => {
    const body = `{"limit":1}${" ".repeat(1024 - 11)}`;
    expect(new TextEncoder().encode(body).byteLength).toBe(1024);
    const response = await POST(request(body, { "content-length": "1024" }));
    expect(response.status).toBe(200);
    expect(runner.run).toHaveBeenCalledWith(
      expect.objectContaining({ purpose: "identity.jobs.run" }),
      { limit: 1 },
    );
  });

  it("rejects declared and chunked over-limit JSON before invoking the runner", async () => {
    const exact = `{"limit":1}${" ".repeat(1024 - 11)}`;
    const declared = await POST(request(exact, { "content-length": "1025" }));
    expect(declared.status).toBe(413);

    const oversized = new TextEncoder().encode(`${exact}é`);
    const stream = new ReadableStream<Uint8Array>({
      start(controller) {
        controller.enqueue(oversized.slice(0, 1024));
        controller.enqueue(oversized.slice(1024));
        controller.close();
      },
    });
    const chunked = await POST(request(stream));
    expect(chunked.status).toBe(413);
    expect(runner.run).not.toHaveBeenCalled();
  });

  it("rejects wrong scope or missing bearer authentication", async () => {
    process.env.INTERNAL_JOB_SCOPES = "billing.jobs.run";
    expect((await POST(request("{}"))).status).toBe(403);
    process.env.INTERNAL_JOB_SCOPES = "identity.jobs.run";
    const noAuth = await POST(
      new Request(
        "https://internal.test/api/internal/jobs/identity-invitations/run",
        {
          method: "POST",
          headers: { "content-type": "application/json" },
          body: "{}",
        },
      ),
    );
    expect(noAuth.status).toBe(401);
    expect(runner.run).not.toHaveBeenCalled();
  });
});
