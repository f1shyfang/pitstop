import { beforeEach, expect, it, vi } from "vitest";
import type { AppTx } from "@/lib/db";
import type { SocialScope } from "../domain/contracts";
import { context } from "../testing/fixtures";
import { commands, executeSocialCommand, permissionFor } from "./commands";

const mock = vi.hoisted(() => ({
  authorize: vi.fn(),
  claim: vi.fn(),
  load: vi.fn(),
  save: vi.fn(),
  operation: vi.fn(),
  enqueue: vi.fn(),
  cancel: vi.fn(),
  context: vi.fn(),
  preview: vi.fn(),
  revision: vi.fn(),
  quote: vi.fn(),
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
  loadContext: mock.context,
}));
vi.mock("../infrastructure/revision-repository", () => ({
  loadRevision: mock.revision,
}));
vi.mock("./preparation", () => ({ preparePreview: mock.preview }));
vi.mock("./source-authorization", () => ({ authorizeSocialContext: vi.fn() }));
vi.mock("../infrastructure/runtime", () => ({
  operationIdentity: (a: SocialScope, operationId: string) => ({
    workspaceId: a.workspaceId,
    actorId: a.actor.userId,
    operationId,
  }),
  enqueueSocialWork: mock.enqueue,
  quoteSocialWork: mock.quote,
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
  expect(mock.authorize.mock.calls.map((call) => call[2])).toEqual([
    "write",
    "write",
    "read",
  ]);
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

it.each(["create", "edit"] as const)(
  "does not expose a later brief to a write-only %s replay",
  async (action) => {
    mock.claim.mockResolvedValue(false);
    mock.authorize
      .mockResolvedValueOnce(scope)
      .mockRejectedValueOnce(new Error("no read grant"));
    await expect(
      executeSocialCommand(tx, scope, action, "brief", {
        workspaceId,
        operationId,
        fields: { topic: "original" },
        ...(action === "edit" ? { expectedHeadVersion: 2 } : {}),
      }),
    ).rejects.toThrow("no read grant");
    expect(mock.load).not.toHaveBeenCalled();
    expect(mock.save).not.toHaveBeenCalled();
  },
);

it("quotes only the current selection version and includes it in immutable refinement work", async () => {
  const saved = context();
  const revision = {
    id: "parent",
    variantId: "set:2",
    setId: "set",
    body: "One idea",
    context: saved,
  };
  const refine = {
    revisionId: revision.id,
    expectedSelectionVersion: 4,
    instruction: "Use a question",
    processing: "allowed",
  };
  mock.context.mockResolvedValue({
    stage: "confirmed",
    actorId: scope.actor.userId,
    context: saved,
  });
  mock.revision.mockResolvedValue({ revision, selection: { version: 5 } });
  const run = () =>
    executeSocialCommand(tx, scope, "generationQuote", saved.id, {
      workspaceId,
      operationId,
      refine,
    });
  await expect(run()).rejects.toThrow("STALE_SELECTION");
  expect(mock.quote).not.toHaveBeenCalled();
  mock.revision.mockResolvedValue({ revision, selection: { version: 4 } });
  await run();
  expect(mock.quote).toHaveBeenCalledWith(tx, scope, operationId, saved, {
    purpose: "refine",
    setId: "set",
    variantId: "set:2",
    revisionId: "parent",
    expectedSelectionVersion: 4,
    refinement: {
      slot: 2,
      parentText: "One idea",
      instruction: "Use a question",
      processing: "allowed",
    },
  });
});

it.each(["preparationQuote", "prepare"] as const)(
  "requires preview access before %s",
  async (action) => {
    mock.authorize
      .mockResolvedValueOnce(scope)
      .mockRejectedValueOnce(new Error("no read grant"));
    await expect(
      executeSocialCommand(tx, scope, action, "brief", input),
    ).rejects.toThrow("no read grant");
    expect(mock.authorize).toHaveBeenLastCalledWith(tx, scope, "read");
    expect(mock.quote).not.toHaveBeenCalled();
    expect(mock.enqueue).not.toHaveBeenCalled();
  },
);

it("identifies reviewed examples for exclusion without leaking author or permission data", async () => {
  const saved = context();
  mock.operation.mockResolvedValue({
    binding: { purpose: "prepare", platform: "x" },
  });
  mock.preview.mockResolvedValue({ context: saved, signature: "signed" });
  const preview = await executeSocialCommand(
    tx,
    scope,
    "preview",
    operationId,
    { workspaceId },
  );
  expect(mock.authorize).toHaveBeenLastCalledWith(tx, scope, "read");
  expect(preview).toHaveProperty(
    "examples",
    saved.examples.map(({ ref, body, platform }) => ({
      sourceId: ref.id,
      body,
      platform,
    })),
  );
});
