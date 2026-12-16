import { randomUUID } from "node:crypto";
import { describe, expect, it, vi } from "vitest";
import { IdentityError } from "@/lib/api/errors";
import type { Receipt, ReceiptKey } from "../application/idempotency";
import { IntelligenceError } from "../domain/errors";
import {
  createIntelligenceHandlers,
  type IntelligenceRuntime,
} from "./handlers";

const workspaceId = randomUUID(),
  actorId = randomUUID(),
  evidenceId = randomUUID(),
  insightId = randomUUID();
const evidenceBody = { excerpt: "Controlled manual observation" };
const insightBody = {
  kind: "customer",
  title: "Owner interpretation",
  body: "A cited interpretation",
  sources: [{ evidenceId, revision: 1 }],
};
const commands = [
  {
    name: "evidence create",
    target: "evidence",
    method: "POST",
    id: undefined,
    body: evidenceBody,
    spy: "createManualEvidence",
    success: 201,
  },
  {
    name: "evidence correct",
    target: "evidence",
    method: "PATCH",
    id: evidenceId,
    body: { ...evidenceBody, expectedVersion: 1 },
    spy: "correctManualEvidence",
    success: 200,
  },
  {
    name: "insight create",
    target: "insights",
    method: "POST",
    id: undefined,
    body: insightBody,
    spy: "createManualInsight",
    success: 201,
  },
  {
    name: "insight edit",
    target: "insights",
    method: "PATCH",
    id: insightId,
    body: {
      action: "edit",
      expectedVersion: 1,
      title: insightBody.title,
      body: insightBody.body,
      sources: insightBody.sources,
    },
    spy: "updateManualInsight",
    success: 200,
  },
  {
    name: "insight accept",
    target: "insights",
    method: "PATCH",
    id: insightId,
    body: { action: "accept", expectedVersion: 1 },
    spy: "acceptInsight",
    success: 200,
  },
] as const;
function fixture(readiness: unknown = false) {
  const receipts = new Map<string, Receipt>();
  const receiptKey = (key: ReceiptKey) =>
    JSON.stringify([key.workspaceId, key.actorId, key.operation, key.key]);
  const config = { privacyReady: readiness };
  let owner = true,
    allowed = true;
  const evidence = {
    id: evidenceId,
    version: 2,
    excerpt: evidenceBody.excerpt,
  };
  const insight = { id: insightId, version: 2, ...insightBody };
  const versioned = async (
    _tx: unknown,
    _ws: string,
    id: string,
    version: number,
  ) => {
    if (version !== 1)
      throw new IntelligenceError("conflict", "version_conflict");
    return { id, version: 2 };
  };
  const repo = {
    lockWorkspace: vi.fn(),
    lockReceiptScope: vi.fn(),
    findReceipt: vi.fn(
      async (_tx: unknown, key: ReceiptKey) =>
        receipts.get(receiptKey(key)) ?? null,
    ),
    saveReceipt: vi.fn(async (_tx: unknown, value: Receipt) => {
      receipts.set(receiptKey(value), value);
    }),
    saveReceiptSources: vi.fn(),
    createManualEvidence: vi.fn(async () => ({ id: evidenceId, version: 1 })),
    correctManualEvidence: vi.fn(versioned),
    createManualInsight: vi.fn(async () => ({ id: insightId, version: 1 })),
    updateManualInsight: vi.fn(versioned),
    acceptInsight: vi.fn(versioned),
    archiveInsight: vi.fn(versioned),
    scrubEvidence: vi.fn(versioned),
    getEvidence: vi.fn(async () => evidence),
    listEvidence: vi.fn(async () => [evidence]),
    getInsight: vi.fn(async () => insight),
    listInsights: vi.fn(async () => [insight]),
    pendingEvidenceInvalidationDestinations: vi.fn(async () => []),
  };
  const audit = vi.fn();
  const runtime = {
    repository: repo,
    config,
    idempotencySecret: "controlled-manual-readiness-secret-00000",
    guardMutation: vi.fn(),
    requireActor: vi.fn(async () => ({
      userId: actorId,
      clerkUserId: "controlled",
      sessionId: "controlled",
    })),
    withWorkspace: vi.fn(
      async (
        _actor: unknown,
        ws: string,
        role: string,
        run: (ctx: unknown, tx: unknown) => unknown,
      ) => {
        if (!allowed || ws !== workspaceId)
          throw new IdentityError("NOT_FOUND", "Not found.", 404);
        if (role === "owner" && !owner)
          throw new IdentityError("FORBIDDEN", "Owner required.", 403);
        return run({ workspaceId }, {});
      },
    ),
    appendAudit: audit,
  } as unknown as IntelligenceRuntime;
  const handlers = createIntelligenceHandlers(runtime);
  const call = (
    command: { target: string; method: string; id?: string; body?: unknown },
    key = randomUUID(),
  ) =>
    handlers[command.target as "evidence" | "insights"](
      new Request(`https://local.test/${command.target}`, {
        method: command.method,
        headers: { "content-type": "application/json", "idempotency-key": key },
        ...(command.body === undefined
          ? {}
          : { body: JSON.stringify(command.body) }),
      }),
      workspaceId,
      command.id,
    );
  return {
    repo,
    audit,
    config,
    receipts,
    call,
    setOwner: (value: boolean) => {
      owner = value;
    },
    setAllowed: (value: boolean) => {
      allowed = value;
    },
  };
}
describe("manual authoring readiness after authorized exact receipt lookup", () => {
  it.each(commands)(
    "blocks new $name with false readiness without write, audit or receipt",
    async (command) => {
      const f = fixture(false),
        response = await f.call(command);
      expect(response.status).toBe(503);
      expect((await response.json()).error.code).toBe("PROVIDER_UNAVAILABLE");
      expect(f.repo[command.spy]).not.toHaveBeenCalled();
      expect(f.audit).not.toHaveBeenCalled();
      expect(f.repo.saveReceipt).not.toHaveBeenCalled();
      expect(f.repo.saveReceiptSources).not.toHaveBeenCalled();
      expect(f.repo.findReceipt).toHaveBeenCalledOnce();
    },
  );
  it.each([undefined, null, "true", 1])(
    "requires literal true rather than %s",
    async (value) => {
      const f = fixture(value);
      f.config.privacyReady = value;
      expect((await f.call(commands[0])).status).toBe(503);
      expect(f.repo.createManualEvidence).not.toHaveBeenCalled();
    },
  );
  it.each(commands)(
    "preserves original $name replay after readiness becomes false",
    async (command) => {
      const f = fixture(true),
        key = randomUUID();
      expect((await f.call(command, key)).status).toBe(command.success);
      const count = f.audit.mock.calls.length;
      f.config.privacyReady = false;
      expect((await f.call(command, key)).status).toBe(command.success);
      expect(f.repo[command.spy]).toHaveBeenCalledOnce();
      expect(f.audit).toHaveBeenCalledTimes(count);
      expect(f.repo.saveReceipt).toHaveBeenCalledOnce();
      expect((await f.call(command)).status).toBe(503);
      expect(f.repo[command.spy]).toHaveBeenCalledOnce();
    },
  );
  it("checks captured readiness at new execution after a held receipt read", async () => {
    const f = fixture(true);
    let release!: (value: null) => void;
    f.repo.findReceipt.mockImplementationOnce(
      () =>
        new Promise<null>((yes) => {
          release = yes;
        }),
    );
    const response = f.call(commands[0]);
    await vi.waitFor(() => expect(f.repo.findReceipt).toHaveBeenCalledOnce());
    f.config.privacyReady = false;
    release(null);
    expect((await response).status).toBe(503);
    expect(f.repo.createManualEvidence).not.toHaveBeenCalled();
  });
  it("preserves changed-body and scrubbed receipt conflicts before new-work gate", async () => {
    const f = fixture(true),
      key = randomUUID();
    expect((await f.call(commands[0], key)).status).toBe(201);
    f.config.privacyReady = false;
    expect(
      (
        await f.call(
          { ...commands[0], body: { excerpt: "Changed intent" } },
          key,
        )
      ).status,
    ).toBe(409);
    for (const receipt of f.receipts.values()) receipt.state = "scrubbed";
    expect((await f.call(commands[0], key)).status).toBe(409);
    expect(f.repo.createManualEvidence).toHaveBeenCalledOnce();
  });
  it("retains admitted CAS and blocks stale new execution while not ready", async () => {
    const f = fixture(true),
      command = {
        ...commands[1],
        body: { ...evidenceBody, expectedVersion: 99 },
      };
    expect((await f.call(command)).status).toBe(409);
    f.config.privacyReady = false;
    expect((await f.call(command)).status).toBe(503);
    expect(f.repo.correctManualEvidence).toHaveBeenCalledOnce();
    expect(f.repo.saveReceipt).not.toHaveBeenCalled();
  });
  it("keeps scoped reads, archive and redaction independent of readiness", async () => {
    const f = fixture(false);
    for (const target of ["evidence", "insights"])
      for (const id of [
        undefined,
        target === "evidence" ? evidenceId : insightId,
      ])
        expect((await f.call({ target, method: "GET", id })).status).toBe(200);
    expect(
      (
        await f.call({
          target: "insights",
          method: "PATCH",
          id: insightId,
          body: { action: "archive", expectedVersion: 1 },
        })
      ).status,
    ).toBe(200);
    expect(
      (
        await f.call({
          target: "evidence",
          method: "DELETE",
          id: evidenceId,
          body: { expectedVersion: 1 },
        })
      ).status,
    ).toBe(200);
    expect(f.repo.archiveInsight).toHaveBeenCalledOnce();
    expect(f.repo.scrubEvidence).toHaveBeenCalledOnce();
  });
  it("checks current member/foreign/revoked authority before readiness and replay", async () => {
    const f = fixture(true),
      key = randomUUID();
    expect((await f.call(commands[0], key)).status).toBe(201);
    f.config.privacyReady = false;
    f.setOwner(false);
    expect((await f.call(commands[0], key)).status).toBe(403);
    f.setAllowed(false);
    expect((await f.call(commands[0], key)).status).toBe(404);
    expect(f.repo.findReceipt).toHaveBeenCalledOnce();
    expect(f.repo.createManualEvidence).toHaveBeenCalledOnce();
  });
});
