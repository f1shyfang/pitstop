import { describe, expect, it } from "vitest";
import {
  DistributionPolicyConfigurationError,
  findApprovedDistributionRule,
  parseApprovedDistributionPolicy,
} from "./distribution-policy";

const approvedPolicy = {
  version: 1,
  approvalReference: "creative-review:2026-10",
  revision: 4,
  rules: [
    {
      operation: "video",
      formatKey: "ai",
      modeKey: "ai:video",
      mandatoryDisclosures: ["AI-generated"],
    },
    {
      operation: "video",
      formatKey: "slideshow",
      modeKey: "slideshow",
      mandatoryDisclosures: [],
    },
  ],
};

describe("approved Creative distribution policy", () => {
  it("requires an explicit approved policy and positive revision", () => {
    expect(() => parseApprovedDistributionPolicy(undefined)).toThrow(
      DistributionPolicyConfigurationError,
    );
    expect(() =>
      parseApprovedDistributionPolicy(
        JSON.stringify({ ...approvedPolicy, revision: 0 }),
      ),
    ).toThrow(DistributionPolicyConfigurationError);
  });

  it("matches only an explicit operation, format, and mode rule", () => {
    const policy = parseApprovedDistributionPolicy(
      JSON.stringify(approvedPolicy),
    );
    expect(
      findApprovedDistributionRule(policy, {
        operation: "video",
        formatKey: "ai",
        modeKey: "ai:video",
      })?.mandatoryDisclosures,
    ).toEqual(["AI-generated"]);
    expect(
      findApprovedDistributionRule(policy, {
        operation: "video",
        formatKey: "slideshow",
        modeKey: "slideshow",
      })?.mandatoryDisclosures,
    ).toEqual([]);
    expect(
      findApprovedDistributionRule(policy, {
        operation: "video",
        formatKey: "unknown",
        modeKey: "video",
      }),
    ).toBeNull();
    expect(
      findApprovedDistributionRule(policy, {
        operation: "image",
        formatKey: "ai",
        modeKey: "ai:video",
      }),
    ).toBeNull();
  });

  it("rejects duplicate rules, unknown fields, and malformed disclosures", () => {
    expect(() =>
      parseApprovedDistributionPolicy(
        JSON.stringify({
          ...approvedPolicy,
          rules: [...approvedPolicy.rules, approvedPolicy.rules[0]],
        }),
      ),
    ).toThrow(DistributionPolicyConfigurationError);
    expect(() =>
      parseApprovedDistributionPolicy(
        JSON.stringify({ ...approvedPolicy, trusted: true }),
      ),
    ).toThrow(DistributionPolicyConfigurationError);
    expect(() =>
      parseApprovedDistributionPolicy(
        JSON.stringify({
          ...approvedPolicy,
          rules: [
            {
              ...approvedPolicy.rules[0],
              mandatoryDisclosures: [""],
            },
          ],
        }),
      ),
    ).toThrow(DistributionPolicyConfigurationError);
    expect(() =>
      parseApprovedDistributionPolicy(
        JSON.stringify({
          ...approvedPolicy,
          rules: [
            {
              ...approvedPolicy.rules[0],
              inferredDisclosure: true,
            },
          ],
        }),
      ),
    ).toThrow(DistributionPolicyConfigurationError);
  });
});
