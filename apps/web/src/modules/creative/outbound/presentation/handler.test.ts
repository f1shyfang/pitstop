import { randomUUID } from "node:crypto";
import { beforeEach, describe, expect, it, vi } from "vitest";
import { IdentityError } from "@/lib/api/errors";
import type { WorkspaceContext } from "@/lib/auth/workspace";
import type { AppTx } from "@/lib/db";
import type { withOutboundWorkspace } from "../infrastructure/identity";
import { createOutboundHandler, type OutboundWorkflow } from "./handler";

const mocks = vi.hoisted(() => ({
  read: vi.fn(),
  create: vi.fn(),
  audit: vi.fn(),
  confirm: vi.fn(),
  draft: vi.fn(),
  context: vi.fn(),
  validation: vi.fn(),
}));
vi.mock("@/lib/audit", () => ({
  appendAudit: mocks.audit,
  registerAuditActions: vi.fn(),
}));
vi.mock("../infrastructure/persistence", () => ({
  outboundPersistence: () => ({
    readBrief: mocks.read,
    createBrief: mocks.create,
  }),
}));
vi.mock("../infrastructure/content-repository", () => ({
  outboundContentRepository: () => ({
    confirmContext: mocks.confirm,
    readDraft: mocks.draft,
    readContext: mocks.context,
    readValidation: mocks.validation,
  }),
}));
const id = randomUUID();
const workspace: typeof withOutboundWorkspace = async (_id, run) =>
  run(
    {} as AppTx,
    { workspaceId: id, actor: { userId: id } } as WorkspaceContext,
  );
const workflow: OutboundWorkflow = {
  validatorVersion: "test-validator",
  capabilities: vi.fn(),
  contextReview: vi.fn(),
  validation: vi.fn(),
  retry: vi.fn(),
  quote: vi.fn(),
  generation: vi.fn(),
  job: vi.fn(),
  validationStatus: vi.fn(),
};
const handler = createOutboundHandler(workflow, workspace);
const brief = {
  sender: "Alex",
  offer: "Developer documentation tooling",
  audience: "Engineers",
  cta: "May I share an overview?",
  tone: "Concise",
  language: "en",
  facts: [],
};
function request(
  method: string,
  body?: unknown,
  headers: Record<string, string> = {},
) {
  return new Request("http://localhost:3026/api", {
    method,
    headers: {
      origin: "http://localhost:3026",
      "sec-fetch-site": "same-origin",
      "content-type": "application/json",
      ...headers,
    },
    ...(body === undefined ? {} : { body: JSON.stringify(body) }),
  });
}
beforeEach(() => {
  vi.clearAllMocks();
  process.env.APP_ORIGIN = "http://localhost:3026";
  mocks.audit.mockResolvedValue(undefined);
});
describe("outbound HTTP boundary", () => {
  it("uses current workspace authority and private envelopes for reads", async () => {
    mocks.read.mockResolvedValue({ id, version: 1, snapshot: brief });
    const response = await handler(request("GET"), id, ["briefs", id]);
    expect(response.status).toBe(200);
    expect(response.headers.get("cache-control")).toBe("private, no-store");
    expect(await response.json()).toMatchObject({ data: { id, version: 1 } });
  });
  it("creates and audits in the same transaction and rejects unknown fields", async () => {
    mocks.create.mockResolvedValue({ id, version: 1 });
    const good = await handler(
      request("POST", { requestKey: randomUUID(), snapshot: brief }),
      id,
      ["briefs"],
    );
    expect(good.status).toBe(201);
    expect(mocks.audit).toHaveBeenCalledWith(
      expect.anything(),
      expect.objectContaining({
        action: "creative.outbound_changed",
        targetId: id,
      }),
    );
    const bad = await handler(
      request("POST", {
        requestKey: randomUUID(),
        snapshot: brief,
        actorId: randomUUID(),
      }),
      id,
      ["briefs"],
    );
    expect(bad.status).toBe(400);
    expect(mocks.create).toHaveBeenCalledTimes(1);
  });
  it("rejects forged origins before persistence", async () => {
    const response = await handler(
      request(
        "POST",
        { requestKey: randomUUID(), snapshot: brief },
        { origin: "https://other.invalid" },
      ),
      id,
      ["briefs"],
    );
    expect(response.status).toBe(403);
    expect(mocks.create).not.toHaveBeenCalled();
  });
  it("bounds streamed JSON even with no content length", async () => {
    const response = await handler(
      request("POST", { padding: "x".repeat(64_001) }),
      id,
      ["briefs"],
    );
    expect(response.status).toBe(413);
    expect(mocks.create).not.toHaveBeenCalled();
  });
  it("denies malformed routes and slots and hides internal errors", async () => {
    expect(
      (await handler(request("GET"), id, ["briefs", id, "extra", "tail"]))
        .status,
    ).toBe(404);
    mocks.read.mockRejectedValue(new Error("raw-provider-body"));
    const response = await handler(request("GET"), id, ["briefs", id]);
    expect(response.status).toBe(500);
    expect(await response.text()).not.toContain("raw-provider-body");
  });
  it("denies membership loss even when a resource id is known", async () => {
    const denied = createOutboundHandler(workflow, async () => {
      throw new IdentityError("NOT_FOUND", "Resource not found");
    });
    const response = await denied(request("GET"), id, ["briefs", id]);
    expect(response.status).toBe(404);
    expect(mocks.read).not.toHaveBeenCalled();
  });
  it("does not confirm a context based on browser-supplied status", async () => {
    const response = await handler(
      request("POST", { expectedReviewVersion: 1, status: "clear" }),
      id,
      ["contexts", id, "confirmations"],
    );
    expect(response.status).toBe(400);
    expect(mocks.confirm).not.toHaveBeenCalled();
  });
});

it("exports an accepted initial step without requiring unselected follow-ups", async () => {
  const fields = {
    sender: "Alex",
    offer: "A checklist editor",
    audience: "Engineering leads",
    cta: "May I share an example?",
    tone: "concise",
    recipient_name: "Jamie",
    recipient_role: "Manager",
    recipient_company: "Example",
  };
  const facts = Object.entries(fields).map(([attribute, text]) => ({
    id: randomUUID(),
    subject: "manual",
    attribute,
    text,
    classification: "confirmed" as const,
  }));
  const context = {
    id,
    workspaceId: id,
    prospectId: id,
    briefRevisionId: id,
    prospectRevisionId: id,
    briefSnapshot: brief,
    prospectSnapshot: {
      name: "Jamie",
      role: "Manager",
      company: "Example",
      facts: [],
    },
    requiredFactIds: [],
    fieldBindings: Object.fromEntries(facts.map((f) => [f.attribute, f.id])),
    reviewVersion: 1,
    reviewerVersion: "test-validator",
    status: "clear",
    confirmedReviewVersion: 1,
    facts,
    conflicts: [],
  };
  const revision = {
    id: randomUUID(),
    candidateId: randomUUID(),
    draftId: id,
    slot: "initial",
    text: "May I share a checklist example?",
  };
  const identity = {
    workspaceId: id,
    draftId: id,
    slot: "initial",
    textRevisionId: revision.id,
    contextId: id,
    contextReviewVersion: 1,
    precedingRevisionIds: [],
    validatorVersion: "test-validator",
  };
  const validation = {
    id: randomUUID(),
    identity,
    status: "pass",
    findings: [],
    mappings: [],
  };
  mocks.draft.mockResolvedValue({
    id,
    workspaceId: id,
    prospectId: id,
    mode: "existing_connection",
    version: 1,
    contextId: id,
    contextEpoch: 1,
    selected: { initial: revision },
    acceptances: {
      initial: {
        id: randomUUID(),
        identity,
        validationId: validation.id,
        acknowledgedWarningIds: [],
      },
    },
  });
  mocks.context.mockResolvedValue(context);
  mocks.validation.mockResolvedValue(validation);
  const response = await handler(
    request("POST", { expectedVersion: 1, scope: "step", step: "initial" }),
    id,
    ["drafts", id, "exports"],
  );
  expect(response.status).toBe(200);
  expect(await response.json()).toMatchObject({
    data: { text: revision.text },
  });
  expect(mocks.validation).toHaveBeenCalledTimes(1);
});
