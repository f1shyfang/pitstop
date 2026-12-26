import { expect, it, vi } from "vitest";
import type { AppTx } from "@/lib/db";
import { loadSocialBrand } from "@/modules/brand/infrastructure/social-generation-evidence";
import { context, live, now } from "../testing/fixtures";
import type { SocialDispatchAccess } from "./ports";
import {
  authorizeOperationSource,
  guardedLive,
  matchesSourcePolicy,
  type SourcePolicy,
} from "./source-authorization";

vi.mock("@/modules/brand/infrastructure/social-generation-evidence", () => ({
  loadSocialBrand: vi.fn(),
}));
const tx = {} as AppTx;
const access: SocialDispatchAccess = {
  permission: "generate",
  actorId: "a",
  workspaceId: "workspace-1",
  operationId: "operation",
  bindingVersion: 1,
  membershipVersion: 1,
  datasetWorkspaceId: "d",
};
const input = context({ bindingVersion: "1" });
const policy = {
  manifest: { version: "models-1" },
  stagePlanVersion: "social-text-v1",
  policyVersion: "policy-1",
} as SourcePolicy;
it("rejects a foreign worker locator and stale deployment version", async () => {
  await expect(
    authorizeOperationSource(
      tx,
      access,
      { ...access, operationId: "other" },
      policy,
    ),
  ).rejects.toThrow("FORBIDDEN");
  await expect(
    guardedLive(
      tx,
      access,
      input,
      { ...policy, policyVersion: "other" },
      now,
      true,
    ),
  ).rejects.toThrow("CONTEXT_STALE");
});
it("guards rules and inspiration before touching Creative rows", async () => {
  const state = { facts: input.facts, rules: input.rules, live: live(input) };
  vi.mocked(loadSocialBrand)
    .mockResolvedValueOnce({
      ...state,
      live: { ...state.live, mandatoryRuleFingerprint: "changed" },
    })
    .mockResolvedValue(state);
  await expect(
    guardedLive(tx, access, input, policy, now, false),
  ).rejects.toThrow("CONTEXT_STALE");
  await expect(
    guardedLive(tx, access, input, policy, now, false),
  ).rejects.toThrow("RETRIEVAL_UNAVAILABLE");
  const assertExamples = vi.fn().mockRejectedValue(new Error("revoked"));
  await expect(
    guardedLive(
      tx,
      access,
      input,
      { ...policy, retrieval: { assertExamples } },
      now,
      false,
    ),
  ).rejects.toThrow("revoked");
  expect(assertExamples).toHaveBeenCalledOnce();
});

it("allows a format upgrade only for the same legacy deployment policy", () => {
  expect(matchesSourcePolicy("policy-1", "v2@policy-1")).toBe(true);
  expect(matchesSourcePolicy("v2@policy-1", "v2@policy-1")).toBe(true);
  expect(matchesSourcePolicy("v2@policy-1", "policy-1")).toBe(false);
  expect(matchesSourcePolicy("policy-1", "v2@policy-2")).toBe(false);
  expect(matchesSourcePolicy("v2@", "v2@")).toBe(false);
  expect(matchesSourcePolicy("v2@policy-1", "v2@v2@policy-1")).toBe(false);
  expect(matchesSourcePolicy("v3@policy-1", "v3@policy-1")).toBe(false);
});
