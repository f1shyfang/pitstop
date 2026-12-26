import { expect, it } from "vitest";
import { context, live, now } from "../testing/fixtures";
import {
  acceptRevision,
  copyEligible,
  type Revision,
  type Selection,
  type ValidationRecord,
} from "./revisions";
import { validationSignature } from "./validation";

const c = context();
const revision: Revision = {
  id: "revision",
  setId: "set",
  variantId: "variant",
  workspaceId: c.brief.workspaceId,
  origin: "generated",
  context: c,
  parentId: null,
  body: "Edit with care.",
};
const selection: Selection = {
  version: 1,
  setId: "set",
  revisionId: revision.id,
  variantId: revision.variantId,
};
const record: ValidationRecord = {
  id: "validation",
  revisionId: revision.id,
  signature: validationSignature(c, revision.body, "policy"),
  state: "valid",
  contextSignature: c.signature,
  checkerPolicy: "policy",
  warningIds: ["warn"],
};
const input = {
  expectedSelectionVersion: 1,
  live: live(c),
  requiredCheckerPolicy: "policy",
  now,
  acknowledgements: ["warn"],
  acceptanceId: "accept",
};
it("does not restore acceptance after selecting away and back", () => {
  const accepted = acceptRevision(revision, selection, record, input);
  expect(() =>
    copyEligible(revision, { ...selection, version: 3 }, record, accepted, {
      ...input,
      expectedSelectionVersion: 3,
    }),
  ).toThrow("ACCEPTANCE_REQUIRED");
});
it("requires the exact warnings once and a matching validation on export", () => {
  expect(() =>
    acceptRevision(revision, selection, record, {
      ...input,
      acknowledgements: ["warn", "warn"],
    }),
  ).toThrow("WARNING_ACKNOWLEDGEMENT_REQUIRED");
  const accepted = acceptRevision(revision, selection, record, input);
  expect(() =>
    copyEligible(
      revision,
      selection,
      { ...record, id: "other" },
      accepted,
      input,
    ),
  ).toThrow("ACCEPTANCE_REQUIRED");
  expect(() =>
    copyEligible(revision, selection, record, accepted, {
      ...input,
      requiredCheckerPolicy: "changed",
    }),
  ).toThrow("VALIDATION_REQUIRED");
});
