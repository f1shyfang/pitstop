import { expect, it } from "vitest";
import type { Actor } from "@/lib/auth/actor";
import type { ModelManifest } from "../infrastructure/ai";
import type { PreparationInput } from "../infrastructure/source-repository";
import { contextInput } from "../testing/fixtures";
import { socialTextKey } from "./operations";

it("binds the unconfirmed evidence, model and initiating user without hashing session credentials", () => {
  const {
    examples: _examples,
    generationAdmissionUntil: _end,
    confirmedAt: _when,
    ...fields
  } = contextInput();
  const input = {
    ...fields,
    mode: "brand_only" as const,
    candidates: [] as const,
  };
  const model: ModelManifest = {
    version: "1",
    inputBudgetVersion: "1",
    generationId: "model",
    checkerId: "checker",
    embeddingId: "",
    dimensions: 0,
    contextWindow: 32000,
    framingTokenReserve: 32,
  };
  const run = (
    actor: string,
    sessionId: string,
    context = input,
    manifest = model,
  ) =>
    socialTextKey(
      {
        actor: { userId: actor, sessionId } as Actor,
        workspaceId: context.brief.workspaceId,
      },
      "prepare",
      context,
      { purpose: "prepare" },
      manifest,
    ).inputHash;
  const actual = run("alice", "first");
  expect(run("alice", "second")).toBe(actual);
  expect(run("bob", "first")).not.toBe(actual);
  expect(run("alice", "first", { ...input, exclusions: ["example"] })).not.toBe(
    actual,
  );
  expect(
    run("alice", "first", input, { ...model, checkerId: "updated" }),
  ).not.toBe(actual);
});

it("selects exactly one hash format by signed policy, binding retrieval only for v2 RAG", () => {
  const {
    examples: _examples,
    generationAdmissionUntil: _end,
    confirmedAt: _when,
    ...fields
  } = contextInput();
  const manifest: ModelManifest = {
    version: "models-1",
    generationId: "mock/write",
    generationServedId: "writer",
    checkerId: "mock/check",
    checkerServedId: "checker",
    promptVersion: "prompts",
    schemaVersion: "schema",
    inputBudgetVersion: "tokenizer",
    budgetVersion: "budget",
    contextWindow: 32000,
    framingTokenReserve: 32,
    embeddingId: "mock/embed",
    embeddingServedId: "embed",
    dimensions: 2,
  };
  const pins = {
    generationProvider: "mock",
    checkerProvider: "mock",
    embeddingProvider: "mock",
    embeddingVersion: "embedding-1",
  };
  const key = (
    mode: "brand_only" | "rag",
    policyVersion = "v2@policy-1",
    models = manifest,
    providers = pins,
  ) => {
    const context: PreparationInput = {
      ...fields,
      mode,
      policyVersion,
      candidates: [],
    };
    return socialTextKey(
      {
        actor: { userId: "alice" } as Actor,
        workspaceId: fields.brief.workspaceId,
      },
      "prepare",
      context,
      { purpose: "prepare" },
      models,
      providers,
    ).inputHash;
  };
  const legacy = key("brand_only", "policy-1");
  expect(legacy).toBe(
    "bc3cc3c7aded89783f85331fd31d6d8cede158f1bba0eb81e1d6ae3913194abd",
  );
  const text = key("brand_only"),
    rag = key("rag");
  expect(text).not.toBe(legacy);
  const changed = { ...manifest, dimensions: 3 };
  expect(key("brand_only", "policy-1", changed)).not.toBe(legacy);
  expect(key("brand_only", undefined, changed)).toBe(text);
  expect(key("rag", undefined, changed)).not.toBe(rag);
  const swapped = { ...pins, embeddingProvider: "other" };
  expect(key("brand_only", undefined, manifest, swapped)).toBe(text);
  expect(key("rag", undefined, manifest, swapped)).not.toBe(rag);
  for (const mode of ["brand_only", "rag"] as const) {
    expect(
      key(mode, undefined, manifest, { ...pins, generationProvider: "other" }),
    ).not.toBe(key(mode));
    expect(() =>
      key(mode, undefined, manifest, { ...pins, checkerProvider: "" }),
    ).toThrow("MODEL_POLICY_UNAVAILABLE");
  }
});
