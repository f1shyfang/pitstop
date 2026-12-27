import { MockEmbeddingModelV4, MockLanguageModelV4 } from "ai/test";
import { afterEach, describe, expect, it, vi } from "vitest";
import { IdentityError } from "@/lib/api/errors";
import * as db from "@/lib/db";
import {
  type ServiceCapability,
  serviceCapabilityForCli,
} from "@/lib/jobs/service";
import { socialIdentity } from "@/modules/identity/application/social-access";
import * as retrieval from "../application/rag-preparation";
import * as operations from "../domain/operations";
import * as modelRuntime from "./model-runtime";
import { socialServices, socialWorkerRuntime } from "./runtime";

function configure() {
  vi.stubEnv("SOCIAL_HEALTH_MAX_AGE_SECONDS", "60");
  vi.stubEnv("SOCIAL_DEPLOYMENT_ID", "local");
  vi.stubEnv("SOCIAL_SETTLEMENT_POLICY_VERSION", "v");
  vi.stubEnv("SOCIAL_POLICY_VERSION", "v");
  vi.spyOn(modelRuntime, "loadSocialModelConfig").mockReturnValue({
    enabled: true,
    manifest: {
      version: "v",
      generationId: "fixture/g",
      checkerId: "fixture/c",
      generationServedId: "g",
      checkerServedId: "c",
      embeddingId: "fixture/e",
      embeddingServedId: "e",
      dimensions: 3,
      contextWindow: 32000,
      framingTokenReserve: 32,
      inputBudgetVersion: "utf8-bytes-v1",
    },
    generator: new MockLanguageModelV4(),
    checker: new MockLanguageModelV4(),
    embedding: new MockEmbeddingModelV4(),
  });
}
describe("social service composition", () => {
  afterEach(() => {
    vi.unstubAllEnvs();
    vi.restoreAllMocks();
  });
  it("fails closed on cold and repeated construction without live probes", async () => {
    const transport = vi
      .spyOn(globalThis, "fetch")
      .mockRejectedValue(new Error("no network"));
    vi.stubEnv("SOCIAL_GENERATION_MODEL_MANIFEST", "");
    vi.stubEnv("SOCIAL_HEALTH_MAX_AGE_SECONDS", "60");
    vi.stubEnv("SOCIAL_DEPLOYMENT_ID", "local");
    vi.stubEnv("SOCIAL_SETTLEMENT_POLICY_VERSION", "v");
    vi.stubEnv("SOCIAL_POLICY_VERSION", "v");
    for (const build of [
      socialServices,
      socialServices,
      (await import("./runtime")).socialServices,
    ]) {
      expect(() => build("x")).toThrow("FOUNDATION_UNAVAILABLE");
      expect(() => build("linkedin")).toThrow("FOUNDATION_UNAVAILABLE");
    }
    expect(transport).not.toHaveBeenCalled();
  });
  it("constructs fresh retrieval adapters directly for each request without startup registration", () => {
    configure();
    const first = socialServices("x");
    const second = socialServices("x");
    expect(first.retrieval?.stage.reserve).toBeTypeOf("function");
    expect(first.policy.retrieval).toBe(first.retrieval?.sources);
    expect(second.retrieval?.canRetrieve).toBeTypeOf("function");
    expect(second.retrieval).not.toBe(first.retrieval);
  });
  it("isolates faulty retrieval factories from the approved text model", () => {
    configure();
    const factory = vi
      .spyOn(retrieval, "createSocialRetrieval")
      .mockImplementationOnce(() => {
        throw new Error("retrieval unavailable");
      })
      .mockReturnValueOnce({
        sources: {},
        stage: {},
        canRetrieve: async () => true,
      } as unknown as ReturnType<typeof retrieval.createSocialRetrieval>);
    for (let i = 0; i < 2; i++) {
      const runtime = socialServices("x");
      expect(runtime.model.available("x", "brand_only")).toBe(true);
      expect(runtime.retrieval).toBeUndefined();
      expect(runtime.policy.retrieval).toBeUndefined();
    }
    expect(factory).toHaveBeenCalledTimes(2);
  });
  it("distinguishes an actor denial from a failed dispatch service", async () => {
    configure();
    vi.stubEnv("INTERNAL_JOB_SCOPES", "creative.jobs.run");
    vi.stubEnv("INTERNAL_JOB_TOKEN", "fixture".repeat(6));
    const service = serviceCapabilityForCli("creative.jobs.run");
    vi.spyOn(db, "getDb").mockReturnValue({} as db.AppDb);
    const createRunner = vi.spyOn(operations, "createSocialTextRunner");
    socialWorkerRuntime(service, "x");
    const { authorize } = createRunner.mock.calls[0][0];
    const tx = {} as db.AppTx;
    const id = {
      workspaceId: "workspace",
      actorId: "actor",
      operationId: "job",
    };
    const outage = new IdentityError("PROVIDER_UNAVAILABLE", "unavailable");
    vi.spyOn(socialIdentity, "authorizeDispatch")
      .mockRejectedValueOnce(new IdentityError("NOT_FOUND", "removed"))
      .mockRejectedValueOnce(
        new IdentityError("FORBIDDEN", "Social permission required."),
      )
      .mockRejectedValueOnce(outage)
      .mockRejectedValueOnce(new IdentityError("FORBIDDEN", "disabled"));
    for (let denial = 0; denial < 2; denial++)
      await expect(authorize(tx, id)).rejects.toMatchObject({
        code: "DISPATCH_DENIED",
        status: 403,
      });
    await expect(authorize(tx, id)).rejects.toBe(outage);
    vi.stubEnv("INTERNAL_JOB_SCOPES", "");
    await expect(authorize(tx, id)).rejects.toMatchObject({
      code: "FORBIDDEN",
    });
  });
  it("requires an authenticated service capability before consulting policy", () => {
    expect(() =>
      socialWorkerRuntime(
        { purpose: "creative.jobs.run" } as ServiceCapability,
        "x",
      ),
    ).toThrow("Service purpose");
  });
});
