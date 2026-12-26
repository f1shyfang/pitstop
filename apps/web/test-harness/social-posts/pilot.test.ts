import { randomUUID } from "node:crypto";
import { describe, expect, it } from "vitest";
import {
  checkQuotedBrief,
  checkScope,
  checkSelection,
  checkUnavailable,
  disabledTarget,
  evidencePath,
} from "./pilot";

function valid() {
  return {
    VERIFY_SOCIAL_BROWSER_MODE: "disabled",
    VERIFY_SOCIAL_STAGE_HOST: "test.pitstop.invalid",
    VERIFY_SOCIAL_STAGE_ORIGIN: "https://test.pitstop.invalid",
    VERIFY_SOCIAL_WORKSPACE_ID: randomUUID(),
    VERIFY_SOCIAL_WORKSPACE_NAME: "Pilot",
    VERIFY_SOCIAL_ACTOR_ID: randomUUID(),
    VERIFY_SOCIAL_BRAND_ID: randomUUID(),
    VERIFY_SOCIAL_EVIDENCE_DIR: "/tmp/test-output",
    VERIFY_TOOLS_DIR: "/tmp/test-tools",
  };
}

describe("X pilot safety checks", () => {
  it.each([
    { VERIFY_SOCIAL_BROWSER_MODE: "brand_only" },
    { VERIFY_SOCIAL_SPEND_APPROVED: "YES" },
    { VERIFY_SOCIAL_MAX_UNITS: "1" },
    {
      VERIFY_SOCIAL_STAGE_HOST: "pitstop.invalid",
      VERIFY_SOCIAL_STAGE_ORIGIN: "https://pitstop.invalid",
    },
    { VERIFY_SOCIAL_STAGE_ORIGIN: "http://test.pitstop.invalid" },
    {
      VERIFY_SOCIAL_STAGE_HOST: "test.pitstop.invalid@live.invalid",
      VERIFY_SOCIAL_STAGE_ORIGIN: "https://test.pitstop.invalid@live.invalid",
    },
    { VERIFY_SOCIAL_WORKSPACE_NAME: " " },
    { VERIFY_SOCIAL_ACTOR_ID: "" },
    { VERIFY_SOCIAL_BRAND_ID: "" },
    { VERIFY_SOCIAL_EVIDENCE_DIR: "relative" },
  ])("rejects an unsafe or missing input %j", (change) => {
    expect(() => disabledTarget({ ...valid(), ...change })).toThrow();
  });
  it("binds the exact actor, workspace, X platform and full Brand subject", () => {
    const pin = disabledTarget(valid());
    const data = {
      actor: { id: pin.actorId },
      selectedWorkspaceId: pin.workspaceId,
    };
    checkScope({ data }, pin);
    for (const bad of [
      { actor: { id: randomUUID() } },
      { selectedWorkspaceId: randomUUID() },
    ])
      expect(() => checkScope({ data: { ...data, ...bad } }, pin)).toThrow();
    const defaults = { platform: "x", subject: pin.subject };
    checkSelection(defaults, pin);
    expect(() =>
      checkSelection({ ...defaults, platform: "linkedin" }, pin),
    ).toThrow();
    for (const field of ["brandId", "productId", "speakerId"])
      expect(() =>
        checkSelection(
          { ...defaults, subject: { ...pin.subject, [field]: randomUUID() } },
          pin,
        ),
      ).toThrow();
  });
  it("binds the saved preparation brief to the quoted revision before consent", () => {
    const pin = disabledTarget(valid());
    const id = randomUUID();
    const revision = randomUUID();
    const brief = {
      id,
      revision,
      workspaceId: pin.workspaceId,
      platform: "x",
      subject: pin.subject,
    };
    checkQuotedBrief(brief, pin, id, revision);
    for (const change of [
      { id: randomUUID() },
      { revision: randomUUID() },
      { workspaceId: randomUUID() },
      { platform: "linkedin" },
      { subject: { ...pin.subject, brandId: randomUUID() } },
    ])
      expect(() =>
        checkQuotedBrief({ ...brief, ...change }, pin, id, revision),
      ).toThrow();
  });
  it("only accepts the structured unavailable response", () => {
    const off = { available: false, code: "FOUNDATION_UNAVAILABLE", modes: [] };
    checkUnavailable(503, off);
    for (const status of [200, 401, 403, 404, 500])
      expect(() => checkUnavailable(status, off)).toThrow();
    for (const change of [
      { available: true },
      { modes: ["rag"] },
      { modes: ["brand_only"] },
      { code: "UNKNOWN" },
    ])
      expect(() => checkUnavailable(503, { ...off, ...change })).toThrow();
  });
  it("refuses a public evidence parent", async () => {
    await expect(evidencePath(disabledTarget(valid()))).rejects.toThrow(
      "prerequisite",
    );
  });
});
