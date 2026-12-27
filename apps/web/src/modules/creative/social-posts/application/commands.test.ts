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
  replay: vi.fn(),
  lookup: vi.fn(),
  result: vi.fn(),
  status: vi.fn(),
  head: vi.fn(),
  check: vi.fn(),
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
  projectRunVariant: mock.head,
}));
vi.mock("./preparation", () => ({ preparePreview: mock.preview }));
vi.mock("./source-authorization", () => ({
  authorizeSocialContext: vi.fn(),
  authorizeRunStatus: mock.status,
}));
vi.mock("./revisions", () => ({ currentValidation: mock.check }));
vi.mock("../infrastructure/runtime", () => ({
  operationIdentity: (a: SocialScope, operationId: string) => ({
    workspaceId: a.workspaceId,
    actorId: a.actor.userId,
    operationId,
  }),
  enqueueSocialWork: mock.enqueue,
  quoteSocialWork: mock.quote,
  replayGenerationQuote: mock.replay,
  socialRuntime: () => ({
    authorize: vi.fn(),
    runner: { cancel: mock.cancel, lookup: mock.lookup, result: mock.result },
  }),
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

it.each(["prepare", "recovery_prepare"] as const)(
  "identifies reviewed %s examples for exclusion without leaking author or permission data",
  async (purpose) => {
    const saved = context();
    mock.operation.mockResolvedValue({
      binding: { purpose, platform: "x" },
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
  },
);

it.each([
  "preparationQuote",
  "prepare",
  "generationQuote",
  "run",
  "preview",
  "confirm",
] as const)(
  "rejects every incomplete grant combination before %s",
  async (action) => {
    for (const generate of [false, true]) {
      for (const read of [false, true]) {
        for (const write of [false, true]) {
          if (generate && read && (action !== "confirm" || write)) continue;
          const grants = { generate, read, write };
          mock.authorize.mockImplementation(
            async (_tx, _scope, permission: keyof typeof grants) => {
              if (!grants[permission]) throw new Error("missing grant");
              return scope;
            },
          );
          await expect(
            executeSocialCommand(tx, scope, action, operationId, input),
          ).rejects.toThrow("missing grant");
        }
      }
    }
    expect(mock.load).not.toHaveBeenCalled();
    expect(mock.operation).not.toHaveBeenCalled();
    expect(mock.context).not.toHaveBeenCalled();
    expect(mock.enqueue).not.toHaveBeenCalled();
  },
);

it("passes a partial topic patch and explicit clears without filling omitted fields", async () => {
  mock.claim.mockResolvedValue(true);
  const fields = { topic: "Specific topic", objective: null };
  await executeSocialCommand(tx, scope, "edit", "brief", {
    workspaceId,
    operationId,
    expectedHeadVersion: 2,
    fields,
  });
  expect(mock.save.mock.calls[0][2].fields).toStrictEqual(fields);
});

it("replays only the exact published refinement without requiring its old parent head", async () => {
  const saved = context();
  const refine = {
    revisionId: "parent",
    expectedSelectionVersion: 1,
    instruction: "Shorten",
    processing: "allowed",
  };
  const ticket = { operationId, quoteId, units: 1, expiresAt: Date.now() };
  mock.context.mockResolvedValue({
    stage: "confirmed",
    actorId: scope.actor.userId,
    context: saved,
  });
  mock.replay
    .mockResolvedValueOnce(ticket)
    .mockRejectedValueOnce(new Error("IDEMPOTENCY_CONFLICT"));
  const run = (instruction: string) =>
    executeSocialCommand(tx, scope, "generationQuote", saved.id, {
      workspaceId,
      operationId,
      refine: { ...refine, instruction },
    });
  expect(await run("Shorten")).toEqual(ticket);
  expect(mock.replay).toHaveBeenCalledWith(
    tx,
    scope,
    operationId,
    saved.id,
    refine,
  );
  await expect(run("Expand")).rejects.toThrow("IDEMPOTENCY_CONFLICT");
  expect(mock.replay).toHaveBeenLastCalledWith(
    tx,
    scope,
    operationId,
    saved.id,
    { ...refine, instruction: "Expand" },
  );
  expect(mock.revision).not.toHaveBeenCalled();
  expect(mock.quote).not.toHaveBeenCalled();
});

function completed(purpose: "full" | "refine") {
  const slots = purpose === "full" ? [1, 2, 3] : [2];
  const setId = "set",
    contextId = "original";
  mock.operation.mockResolvedValue({
    binding: { operationId, purpose, contextId, platform: "x" },
    work: { purpose, setId },
  });
  mock.lookup.mockResolvedValue({
    id: operationId,
    phase: "completed",
    version: 8,
    purpose,
    checks: { obsolete: "blocked" },
  });
  mock.status.mockResolvedValue({
    setId,
    contextId,
    variants: slots.map((slot) => ({ slot, revisionId: `old-${slot}` })),
  });
  const selection = {
    setId,
    version: 3,
    revisionId: "current-2",
    variantId: "set:2",
  };
  mock.head.mockImplementation(
    async (_tx, _workspaceId, _setId, _contextId, original: string) => {
      const slot = Number(original.slice(-1));
      return {
        revision: {
          id: `current-${slot}`,
          body: `Current ${slot}`,
          variantId: `set:${slot}`,
          context: context(),
        },
        selection,
      };
    },
  );
  mock.check.mockImplementation(async (_tx, revision) =>
    revision.id === "current-2" ? { state: "valid" } : null,
  );
  const read = () =>
    executeSocialCommand(tx, scope, "status", operationId, { workspaceId });
  return { read, slots, selection };
}
it.each(["full", "refine"] as const)(
  "projects %s status onto authorized current bodies and checks only",
  async (purpose) => {
    const { read, slots, selection } = completed(purpose);
    expect(await read()).toEqual({
      operationId,
      purpose,
      phase: "completed",
      version: 8,
      setId: "set",
      variants: slots.map((slot) => ({
        slot,
        body: `Current ${slot}`,
        variantId: `set:${slot}`,
        revisionId: `current-${slot}`,
        selection,
      })),
      checks: Object.fromEntries(
        slots.map((slot) => [
          `current-${slot}`,
          slot === 2 ? "valid" : "unavailable",
        ]),
      ),
    });
    expect(mock.status).toHaveBeenCalledOnce();
    expect(mock.result).not.toHaveBeenCalled();
    expect(mock.head).toHaveBeenCalledWith(
      tx,
      workspaceId,
      "set",
      "original",
      "old-2",
    );
    mock.status.mockRejectedValueOnce(new Error("revoked"));
    await expect(read()).rejects.toThrow("revoked");
    expect(mock.head).toHaveBeenCalledTimes(slots.length);
  },
);
it.each(["full", "refine"] as const)(
  "returns metadata only for a superseded %s, with no obsolete selection or checks",
  async (purpose) => {
    const { read } = completed(purpose);
    mock.head.mockResolvedValueOnce(null);
    expect(await read()).toStrictEqual({
      operationId,
      purpose,
      phase: "completed",
      version: 8,
      superseded: true,
    });
    expect(mock.result).not.toHaveBeenCalled();
    expect(mock.check).not.toHaveBeenCalled();
  },
);

it.each(["full", "refine"] as const)(
  "keeps a completed %s submission replay metadata-only until the guarded GET",
  async (purpose) => {
    mock.operation.mockResolvedValue({ binding: { purpose, operationId } });
    mock.enqueue.mockResolvedValue({
      id: operationId,
      purpose,
      phase: "completed",
      version: 4,
      checks: { old: "valid" },
      body: "obsolete",
    });
    expect(
      await executeSocialCommand(tx, scope, "run", "", input),
    ).toStrictEqual({
      operationId,
      purpose,
      phase: "completed",
      version: 4,
      checks: {},
    });
    expect(mock.authorize.mock.calls.map((call) => call[2])).toEqual([
      "generate",
      "read",
    ]);
    expect(mock.result).not.toHaveBeenCalled();
  },
);
