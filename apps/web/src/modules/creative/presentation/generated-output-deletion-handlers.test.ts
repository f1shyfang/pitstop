import { describe, expect, it, vi } from "vitest";
import { IdentityError } from "@/lib/api/errors";
import { GeneratedOutputDeletionError } from "../application/generated-output-deletion";
import type {
  CreativeIdentityPort,
  CreativePrincipal,
  CreativeTransaction,
} from "../domain/contracts";
import { createGeneratedOutputDeletionHandler } from "./generated-output-deletion-handlers";

const mediaId = "00000000-0000-4000-8000-000000000001";
function fixture() {
  const principal: CreativePrincipal = {
    workspaceId: "workspace",
    actorId: "current-member",
    permissions: new Set(["archive"]),
  };
  const tx = {} as CreativeTransaction;
  const identity: CreativeIdentityPort = {
    guardMutation: vi.fn(),
    withWorkspaceRead: vi.fn(),
    withWorkspaceMutation: vi.fn(async (_r, _role, run) => run(principal, tx)),
  };
  const admit = vi.fn().mockResolvedValue({
    deletionId: "receipt",
    assetId: mediaId,
    sourceVersion: 2,
  });
  return {
    identity,
    admit,
    handler: createGeneratedOutputDeletionHandler({ identity, admit }),
  };
}
function request(
  body: unknown = { expectedVersion: 2 },
  key = "delete-request-001",
) {
  return new Request(
    `https://app.invalid/api/workspaces/workspace/creative/media/${mediaId}`,
    {
      method: "DELETE",
      headers: { "Content-Type": "application/json", "Idempotency-Key": key },
      body: JSON.stringify(body),
    },
  );
}
describe("captured output DELETE boundary", () => {
  it("admits through current-member transaction and returns only immutable receipt", async () => {
    const f = fixture();
    const response = await f.handler(request(), mediaId);
    expect(response.status).toBe(202);
    expect(response.headers.get("cache-control")).toContain("no-store");
    expect((await response.json()).data).toEqual({
      deletionId: "receipt",
      assetId: mediaId,
      sourceVersion: 2,
    });
    expect(f.identity.withWorkspaceMutation).toHaveBeenCalledWith(
      expect.any(Request),
      "member",
      expect.any(Function),
    );
    expect(f.admit.mock.calls[0][2]).toEqual({
      mediaId,
      expectedVersion: 2,
      idempotencyKey: "delete-request-001",
    });
  });
  for (const body of [
    { expectedVersion: 0 },
    { expectedVersion: 2, objectKey: "forged" },
    { expectedVersion: 2, jobId: mediaId },
    { expectedVersion: 2147483646 },
  ]) {
    it(`rejects invalid or caller-authored storage lineage ${JSON.stringify(body)}`, async () => {
      const f = fixture();
      expect((await f.handler(request(body), mediaId)).status).toBe(400);
      expect(f.admit).not.toHaveBeenCalled();
      expect(f.identity.withWorkspaceMutation).not.toHaveBeenCalled();
    });
  }
  it("rejects oversized input before workspace mutation", async () => {
    const f = fixture();
    expect(
      (
        await f.handler(
          request({ expectedVersion: 2, padding: "x".repeat(1100) }),
          mediaId,
        )
      ).status,
    ).toBe(400);
    expect(f.admit).not.toHaveBeenCalled();
  });
  it("enforces origin guard before parsing or mutation", async () => {
    const f = fixture();
    vi.mocked(f.identity.guardMutation).mockImplementation(() => {
      throw new IdentityError("FORBIDDEN", "Origin rejected");
    });
    expect((await f.handler(request(), mediaId)).status).toBe(403);
    expect(f.admit).not.toHaveBeenCalled();
    expect(f.identity.withWorkspaceMutation).not.toHaveBeenCalled();
  });
  it("does not admit after lost membership or foreign workspace authorization", async () => {
    const f = fixture();
    vi.mocked(f.identity.withWorkspaceMutation).mockRejectedValue(
      new IdentityError("NOT_FOUND", "Workspace not found"),
    );
    expect((await f.handler(request(), mediaId)).status).toBe(404);
    expect(f.admit).not.toHaveBeenCalled();
  });
  it("keeps conflicts sanitized and returns no object identity", async () => {
    const f = fixture();
    f.admit.mockRejectedValue(
      new GeneratedOutputDeletionError("CONFLICT", "Output is still in use."),
    );
    const response = await f.handler(request(), mediaId);
    expect(response.status).toBe(409);
    expect(await response.text()).not.toContain("objectKey");
  });
  for (const key of ["short", " ".repeat(8), "x".repeat(201)])
    it("rejects invalid stable key", async () => {
      const f = fixture();
      expect((await f.handler(request(undefined, key), mediaId)).status).toBe(
        400,
      );
      expect(f.admit).not.toHaveBeenCalled();
    });
});
