import { MockEmbeddingModelV4, MockLanguageModelV4 } from "ai/test";
import { PgDialect } from "drizzle-orm/pg-core";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { GET } from "@/app/api/creative/social-posts/capabilities/route";
import { IdentityError } from "@/lib/api/errors";
import type { Actor } from "@/lib/auth/actor";
import { contextInput } from "../testing/fixtures";
import * as capabilities from "./capabilities";

const { user, requireActor, transaction, resolveBinding } = vi.hoisted(() => ({
  user: vi.fn(),
  requireActor: vi.fn(),
  transaction: vi.fn(),
  resolveBinding: vi.fn(),
}));
vi.mock("@clerk/nextjs/server", () => ({
  auth: async () => ({ userId: await user() }),
}));
vi.mock("@/lib/auth/actor", () => ({ requireActor }));
vi.mock("@/lib/db", () => ({ getDb: () => ({ transaction }) }));
vi.mock("@/modules/identity/application/dataset-bindings", () => ({
  resolveDatasetBindingInTransaction: resolveBinding,
}));

const workspaceId = "20000000-0000-4000-8000-000000000001";
const datasetWorkspaceId = "20000000-0000-4000-8000-000000000002";
const actor = { userId: "actor", clerkUserId: "user" } as Actor;
const url = "https://app.test/api/creative/social-posts/capabilities";
const request = new Request(`${url}?workspaceId=${workspaceId}`);
const tx = { execute: vi.fn(), select: vi.fn() };
const owners = [
  "brand_confirmed_purposes",
  "creative_text_runner",
  "billing_social_actions",
] as const;

function ready() {
  const both = async () => ["rag", "brand_only"] as const;
  const ports = {
    brand_confirmed_purposes: vi.fn(both),
    creative_text_runner: vi.fn(both),
    billing_social_actions: vi.fn(both),
    canRetrieve: vi.fn(async () => true),
  };
  return {
    ports,
    get: capabilities.createSocialCapabilities(user, () => ports),
  };
}

async function expectUnavailable(
  response: Response,
  missing: readonly string[],
) {
  expect(response.status).toBe(503);
  expect(response.headers.get("cache-control")).toBe("private, no-store");
  expect(await response.json()).toEqual({
    available: false,
    code: "FOUNDATION_UNAVAILABLE",
    modes: [],
    missing,
  });
}

describe("social-post production composition gate", () => {
  beforeEach(() => {
    user.mockResolvedValue(actor.clerkUserId);
    requireActor.mockResolvedValue(actor);
    transaction.mockImplementation((run) => run(tx));
    resolveBinding.mockResolvedValue({
      workspaceId,
      datasetWorkspaceId,
      actorId: actor.userId,
    });
  });
  afterEach(() => {
    vi.restoreAllMocks();
    vi.resetAllMocks();
    vi.unstubAllEnvs();
  });

  it("rejects an unauthenticated request before looking up a workspace", async () => {
    user.mockResolvedValue(null);
    const response = await GET(new Request(url));
    expect(response.status).toBe(401);
    expect((await response.json()).error.code).toBe("UNAUTHENTICATED");
    expect(transaction).not.toHaveBeenCalled();
  });

  it("does not leak authentication failures", async () => {
    user.mockRejectedValue(new Error("private credential"));
    await expectUnavailable(await GET(request), []);
  });

  it("retains validation and Identity errors before invoking any probe", async () => {
    const { get, ports } = ready();
    expect((await get(new Request(url))).status).toBe(400);
    expect((await get(new Request(`${url}?workspaceId=invalid`))).status).toBe(
      400,
    );
    expect(transaction).not.toHaveBeenCalled();
    resolveBinding.mockRejectedValue(
      new IdentityError("NOT_FOUND", "Not found."),
    );
    expect((await get(request)).status).toBe(404);
    expect(resolveBinding).toHaveBeenCalledWith(tx, actor, workspaceId);
    for (const owner of owners) expect(ports[owner]).not.toHaveBeenCalled();
  });

  it("refuses an actor change or mismatched workspace before probing", async () => {
    const { get, ports } = ready();
    user.mockResolvedValueOnce("another-session-user");
    expect((await get(request)).status).toBe(401);
    expect(resolveBinding).not.toHaveBeenCalled();
    resolveBinding.mockResolvedValueOnce({
      actorId: actor.userId,
      workspaceId: datasetWorkspaceId,
      datasetWorkspaceId,
    });
    await expectUnavailable(await get(request), ["identity_workspace_bridge"]);
    for (const owner of owners) expect(ports[owner]).not.toHaveBeenCalled();
  });

  it("reports unbound server services even with a valid Identity binding", async () => {
    await expectUnavailable(await GET(request), owners);
    expect(resolveBinding).toHaveBeenCalledWith(tx, actor, workspaceId);
  });

  it.each(owners)("fails closed when %s is missing", async (owner) => {
    const { ports } = ready();
    const get = capabilities.createSocialCapabilities(user, () => ({
      ...ports,
      [owner]: undefined,
    }));
    await expectUnavailable(await get(request), [owner]);
    expect(ports.canRetrieve).not.toHaveBeenCalled();
  });

  it.each(owners)(
    "rejects empty support and sanitizes failures from %s",
    async (owner) => {
      const { ports } = ready();
      const empty = capabilities.createSocialCapabilities(user, () => ({
        ...ports,
        [owner]: async () => [],
      }));
      await expectUnavailable(await empty(request), [owner]);
      ports[owner].mockRejectedValue(new Error("private provider details"));
      const failed = capabilities.createSocialCapabilities(user, () => ports);
      await expectUnavailable(await failed(request), [owner]);
    },
  );

  it("intersects modes in the authorized transaction and cannot upgrade a workspace from request flags", async () => {
    const { ports } = ready();
    const get = capabilities.createSocialCapabilities(user, () => ({
      ...ports,
      billing_social_actions: async () => ["brand_only"],
    }));
    const response = await get(
      new Request(`${request.url}&mode=rag&available=true`),
    );
    expect(await response.json()).toEqual({
      available: true,
      modes: ["brand_only"],
    });
    expect(ports.creative_text_runner).toHaveBeenCalledWith(tx, {
      actor,
      workspaceId,
    });
    expect(ports.canRetrieve).not.toHaveBeenCalled();
  });

  it("withholds rag without Dataset rights and rejects disjoint support", async () => {
    const { ports, get } = ready();
    ports.canRetrieve.mockResolvedValue(false);
    expect(await (await get(request)).json()).toEqual({
      available: true,
      modes: ["brand_only"],
    });
    const ragOnly = capabilities.createSocialCapabilities(user, () => ({
      ...ports,
      brand_confirmed_purposes: async () => ["rag"],
    }));
    await expectUnavailable(await ragOnly(request), []);
    const disjoint = capabilities.createSocialCapabilities(user, () => ({
      ...ports,
      brand_confirmed_purposes: async () => ["rag"],
      creative_text_runner: async () => ["brand_only"],
    }));
    await expectUnavailable(await disjoint(request), []);
    ports.canRetrieve.mockRejectedValue(new Error("private dataset details"));
    await expectUnavailable(await get(request), []);
  });

  it("runs the three real owner probes and Dataset eligibility without dispatch or settlement", async () => {
    vi.stubEnv("DATASETS_ENABLED", "true");
    const { brief, facts } = contextInput();
    const generate = vi.fn();
    const authorize = vi.fn();
    const resolveEvidence = vi.fn();
    vi.spyOn(capabilities, "socialGenerationServices").mockReturnValue({
      readBrand: async () => ({
        workspaceId,
        actorId: actor.userId,
        subject: brief.subject,
        platform: brief.platform,
        binding: null,
        rules: [],
        rulePolicyVersion: "1",
        modes: ["rag", "brand_only"],
        facts: facts.map((fact) => ({
          workspaceId,
          fact,
          current: fact.ref,
          status: "confirmed",
          processing: "allowed",
          publicOutput: "allowed",
        })),
      }),
      authorize,
      resolveEvidence,
      model: {
        enabled: true,
        generator: new MockLanguageModelV4({ doGenerate: generate }),
        checker: new MockLanguageModelV4({ doGenerate: generate }),
        embedding: new MockEmbeddingModelV4({ doEmbed: generate }),
        manifest: {
          version: "1",
          inputBudgetVersion: "utf8-bytes-v1",
          generationId: "writer",
          checkerId: "checker",
          embeddingId: "embedding",
          dimensions: 3,
          framingTokenReserve: 32,
          contextWindow: 32000,
        },
      },
    });
    const pricedActions = Object.fromEntries(
      ["prepare", "generate", "refine", "validate"].map((action) => [
        `creative.social.${action}`,
        {
          feature: "social",
          units: "5",
          inputSchema: {
            type: "object",
            additionalProperties: false,
            required: ["requestHash"],
            properties: {
              requestHash: { type: "string", minLength: 64, maxLength: 64 },
            },
          },
          outputPolicy: {
            mode: "fixed",
            outputCount: action === "generate" ? 3 : 1,
          },
        },
      ]),
    );
    const limit = vi.fn().mockResolvedValue([]);
    tx.select.mockReturnValue({ from: () => ({ where: () => ({ limit }) }) });
    const dialect = new PgDialect();
    const examples = [{ id: "first" }, { id: "second" }];
    tx.execute.mockImplementation(async (statement) => {
      const { sql, params } = dialect.sqlToQuery(statement);
      if (sql.includes("brand_profiles"))
        return [{ workspaceId, brandId: brief.subject.brandId }];
      if (sql.includes("identity_workspaces"))
        return [{ owner_user_id: actor.userId }];
      if (sql.includes("identity_memberships")) return [{ id: "member" }];
      if (sql.includes("billing_workspace_links"))
        return [{ account_id: "account", available: "5" }];
      if (sql.includes("billing_subscriptions"))
        return [
          {
            account_state: "active",
            financial_hold: false,
            status: "active",
            paid_period_start: new Date(0),
            paid_period_end: new Date(Date.now() + 60000),
            approved_by: "reviewer",
            approved_at: new Date(0),
            enabled_at: new Date(0),
            snapshot: { features: { social: true }, pricedActions },
          },
        ];
      if (sql.includes("dataset_posts")) {
        expect(params).toEqual([datasetWorkspaceId, brief.platform]);
        expect(sql).toContain("externalModel");
        return examples;
      }
      throw new Error("Unexpected query");
    });
    const response = await GET(request);
    expect(response.status).toBe(200);
    expect(response.headers.get("cache-control")).toBe("private, no-store");
    expect(await response.json()).toEqual({
      available: true,
      modes: ["brand_only", "rag"],
    });
    expect(transaction).toHaveBeenCalledTimes(1);
    expect(requireActor).toHaveBeenCalledWith({ tx });
    expect(limit).toHaveBeenCalledWith(0);
    examples.pop();
    expect(await (await GET(request)).json()).toEqual({
      available: true,
      modes: ["brand_only"],
    });
    expect(generate).not.toHaveBeenCalled();
    expect(authorize).not.toHaveBeenCalled();
    expect(resolveEvidence).not.toHaveBeenCalled();
  });
});
