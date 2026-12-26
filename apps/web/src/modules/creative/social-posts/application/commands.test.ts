import { beforeEach, expect, it, vi } from "vitest";
import type { AppTx } from "@/lib/db";
import type { SocialScope } from "../domain/contracts";
import { commands, executeSocialCommand, permissionFor } from "./commands";

const mock = vi.hoisted(() => ({
  authorize: vi.fn(),
  claim: vi.fn(),
  load: vi.fn(),
  save: vi.fn(),
  operation: vi.fn(),
  enqueue: vi.fn(),
  cancel: vi.fn(),
}));
vi.mock("@/modules/identity/application/social-access", () => ({
  socialIdentity: { authorize: mock.authorize },
}));
vi.mock("../infrastructure/source-repository", async (orig) => ({
  ...(await orig<typeof import("../infrastructure/source-repository")>()),
  claimReplay: mock.claim,
  loadBrief: mock.load,
  saveBrief: mock.save,
  loadOperationSource: mock.operation,
}));
vi.mock("../infrastructure/runtime", () => ({
  operationIdentity: (a: SocialScope, operationId: string) => ({
    workspaceId: a.workspaceId,
    actorId: a.actor.userId,
    operationId,
  }),
  enqueueSocialWork: mock.enqueue,
  socialRuntime: () => ({ runner: { cancel: mock.cancel } }),
}));
const workspaceId = crypto.randomUUID(),
  operationId = crypto.randomUUID(),
  quoteId = crypto.randomUUID();
const scope = {
  workspaceId,
  actor: { userId: "owner" },
} as unknown as SocialScope;
const tx = {} as AppTx;
const input = { workspaceId, operationId, quoteId, consent: true };
beforeEach(() => {
  vi.resetAllMocks();
  mock.authorize.mockResolvedValue(scope);
});
it.each(["prepare", "run"] as const)(
  "requires explicit paid consent and forbids client work on %s",
  (action) => {
    for (const change of [
      { consent: false },
      { consent: undefined },
      { actor: "admin" },
      { inputHash: "fake" },
      { work: {} },
    ]) {
      expect(commands[action].safeParse({ ...input, ...change }).success).toBe(
        false,
      );
    }
    expect(permissionFor(action)).toBe("generate");
  },
);
it("rechecks authorization on repeated brief saves and reads the current version", async () => {
  const data = { workspaceId, operationId, fields: { topic: "topic" } };
  mock.claim.mockResolvedValueOnce(true).mockResolvedValueOnce(false);
  mock.save.mockResolvedValue({ headVersion: 1 });
  mock.load.mockResolvedValue({ headVersion: 2 });
  await executeSocialCommand(tx, scope, "create", "", data);
  expect(await executeSocialCommand(tx, scope, "create", "", data)).toEqual({
    headVersion: 2,
  });
  expect(mock.authorize).toHaveBeenCalledTimes(2);
  expect(mock.save).toHaveBeenCalledOnce();
  expect(mock.claim.mock.calls[0][2]).toBe(mock.claim.mock.calls[1][2]);
  await executeSocialCommand(tx, scope, "create", "", {
    ...data,
    fields: { topic: "other" },
  });
  expect(mock.claim.mock.calls[2][2]).not.toBe(mock.claim.mock.calls[0][2]);
});
it("rejects revoked access and mismatched workspaces before executing", async () => {
  await expect(
    executeSocialCommand(tx, scope, "run", "", {
      ...input,
      workspaceId: crypto.randomUUID(),
    }),
  ).rejects.toThrow("NOT_FOUND");
  mock.authorize.mockRejectedValue(new Error("revoked"));
  await expect(
    executeSocialCommand(tx, scope, "run", "", input),
  ).rejects.toThrow("revoked");
  expect(mock.operation).not.toHaveBeenCalled();
});
it("binds preparation to the quoted brief and relays quote expiry", async () => {
  mock.operation.mockResolvedValue({
    binding: { briefId: "a", purpose: "prepare" },
  });
  await expect(
    executeSocialCommand(tx, scope, "prepare", "b", input),
  ).rejects.toThrow("NOT_FOUND");
  expect(mock.enqueue).not.toHaveBeenCalled();
  mock.enqueue.mockRejectedValue(new Error("EXPIRED"));
  await expect(
    executeSocialCommand(tx, scope, "prepare", "a", input),
  ).rejects.toThrow("EXPIRED");
});
it("forwards version guards and strips lease and receipt metadata on repeated cancellation", async () => {
  mock.operation.mockResolvedValue({ binding: { operationId } });
  mock.cancel.mockResolvedValue({
    phase: "cancelled",
    lease: "private",
    version: 3,
  });
  for (let i = 0; i < 2; i++) {
    const result = await executeSocialCommand(
      tx,
      scope,
      "cancel",
      operationId,
      { workspaceId, version: 2 },
    );
    expect(result).toMatchObject({ phase: "cancelled", version: 3 });
    expect(result).not.toHaveProperty("lease");
  }
  expect(mock.cancel).toHaveBeenCalledWith(
    tx,
    expect.objectContaining({ operationId }),
    2,
  );
});
