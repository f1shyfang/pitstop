import { randomUUID } from "node:crypto";
import { expect, it } from "vitest";
import { revisionInput } from "./revisions";

const key = {
  workspaceId: randomUUID(),
  operationId: randomUUID(),
  expectedSelectionVersion: 1,
};
it.each(["validationQuote", "recoveryQuote"] as const)(
  "requires processing permission for %s",
  (action) => {
    expect(() => revisionInput(action, key)).toThrow();
    expect(
      revisionInput(action, { ...key, processing: "allowed" }),
    ).toMatchObject({ action });
  },
);
it.each(["validate", "recover"] as const)(
  "requires fresh consent and matching operation locator for %s",
  (action) => {
    const input = { ...key, quoteId: randomUUID() };
    expect(() => revisionInput(action, input)).toThrow();
    expect(() =>
      revisionInput(action, { ...input, consent: true, text: "substitute" }),
    ).toThrow();
    expect(revisionInput(action, { ...input, consent: true })).toMatchObject({
      action,
    });
  },
);
it("rejects synthetic checks, hidden authorizations and stale version shapes", () => {
  expect(() =>
    revisionInput("accept", {
      ...key,
      acknowledgements: [],
      validationId: "fabricated",
    }),
  ).toThrow();
  expect(() =>
    revisionInput("edit", {
      ...key,
      revisionId: "r",
      body: "a",
      actorId: randomUUID(),
    }),
  ).toThrow();
  expect(() =>
    revisionInput("erase", { ...key, expectedSelectionVersion: -1 }),
  ).toThrow();
});
