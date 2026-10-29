import { describe, expect, it } from "vitest";
import { getApiAccessView } from "./ApiEntitlement";

describe("getApiAccessView", () => {
  it("shows allowed API access without suggesting key management exists", () => {
    expect(
      getApiAccessView({
        capabilities: [
          { capability: "api.access", decision: "allowed", reason: "approved" },
        ],
      }),
    ).toEqual({
      decision: "allowed",
      reason: "API access is included in the verified plan.",
    });
  });

  it("keeps a denied entitlement distinct from an unavailable result", () => {
    expect(
      getApiAccessView({
        capabilities: [
          {
            capability: "api.access",
            decision: "denied",
            reason: "not_in_approved_plan",
          },
        ],
      }),
    ).toEqual({
      decision: "denied",
      reason: "API access is not included in the verified plan.",
    });
    expect(
      getApiAccessView({
        capabilities: [
          {
            capability: "api.access",
            decision: "unavailable",
            reason: "subscription_not_verified",
          },
        ],
      }).decision,
    ).toBe("unavailable");
  });

  it("does not infer access when the API entitlement is missing", () => {
    expect(getApiAccessView({ capabilities: [] })).toEqual({
      decision: "unavailable",
      reason: "API access could not be verified right now.",
    });
  });
});
