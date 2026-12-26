import { expect, it } from "vitest";
import type { Actor } from "@/lib/auth/actor";
import type { ModelManifest } from "../infrastructure/ai";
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
