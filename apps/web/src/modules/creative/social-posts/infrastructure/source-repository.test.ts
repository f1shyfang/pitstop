import { expect, it } from "vitest";
import { briefFieldsSchema, socialWorkSchema } from "./source-repository";

it("allows incomplete briefs without accepting server identity or version fields", () => {
  expect(briefFieldsSchema.parse({ topic: "A work in progress" })).toEqual({
    topic: "A work in progress",
  });
  expect(
    briefFieldsSchema.safeParse({ workspaceId: "foreign", headVersion: 1 })
      .success,
  ).toBe(false);
});
it("rejects session authority even inside an otherwise valid refinement", () => {
  const work = {
    purpose: "refine",
    expectedSelectionVersion: 1,
    setId: "set",
    variantId: "one",
    revisionId: "parent",
    refinement: {
      slot: 1,
      parentText: "draft",
      instruction: "shorter",
      processing: "allowed",
    },
  };
  expect(socialWorkSchema.parse(work)).toEqual(work);
  for (const expectedSelectionVersion of [undefined, -1, 1.5]) {
    expect(
      socialWorkSchema.safeParse({ ...work, expectedSelectionVersion }).success,
    ).toBe(false);
  }
  expect(
    socialWorkSchema.safeParse({ ...work, actor: { sessionId: "no" } }).success,
  ).toBe(false);
  expect(
    socialWorkSchema.safeParse({
      ...work,
      refinement: { ...work.refinement, sessionId: "no" },
    }).success,
  ).toBe(false);
});

it("requires an exact selection version for validation", () => {
  const work = {
    purpose: "validate",
    revisionId: "parent",
    text: "draft",
    processing: "allowed",
  };
  expect(socialWorkSchema.safeParse(work).success).toBe(false);
  expect(
    socialWorkSchema.safeParse({ ...work, expectedSelectionVersion: 0 })
      .success,
  ).toBe(true);
});

it("distinguishes clearing a brief field from omitting it or forging a version", () => {
  expect(briefFieldsSchema.parse({ audience: null })).toEqual({
    audience: null,
  });
  expect(briefFieldsSchema.parse({})).toEqual({});
  for (const input of [
    { topic: "" },
    { revision: null },
    { subject: { brandId: "id" } },
    { actorId: null },
  ])
    expect(briefFieldsSchema.safeParse(input).success).toBe(false);
});
