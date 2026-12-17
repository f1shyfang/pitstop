import { expect, it } from "vitest";
import { IntelligenceError } from "../domain/errors";
import { toFailure } from "./http";

it("identifies a known retention refusal without disclosing resource identifiers or content", async () => {
  const reply = toFailure(
    new IntelligenceError("conflict", "content_retention_due"),
    "controlled",
  );
  expect(reply.status).toBe(409);
  expect((await reply.json()).error.fields).toEqual({ content: "expired" });
});
it("keeps unknown and foreign targets generic and separate from known retention refusal", async () => {
  for (const error of [
    new IntelligenceError("not_found"),
    new IntelligenceError("conflict", "source_revision_changed"),
    new IntelligenceError("conflict", "version_conflict"),
  ]) {
    expect(
      (await toFailure(error, "controlled").json()).error,
    ).not.toHaveProperty("fields");
  }
});
