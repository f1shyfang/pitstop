import { describe, expect, it } from "vitest";
import {
  researchPlan,
  researchReservationIntent,
  sourceResearchDigests,
} from "./pilot-research-plan";

const source = {
  ordinal: 0,
  provider: "tavily",
  adapterProtocol: "tavily-source/v1",
  targetKind: "source",
  queryDigest: "a".repeat(64),
  digestKeyId: "test-v1",
  requestDigest: "b".repeat(64),
};
const acceptance = {
  jobId: "11111111-1111-4111-8111-111111111111",
  type: "customer_sources",
  configRevision: "c".repeat(64),
  generation: 1,
};

describe("closed pilot research plan commitments", () => {
  it("canonicalizes UUID case to the persisted PostgreSQL identity", () => {
    const id = "aaaaaaaa-bbbb-4ccc-8ddd-eeeeeeeeeeee";
    const child = {
      ordinal: 0,
      provider: "meta_ad_library",
      adapterProtocol: "meta-ad-library/v1",
      targetKind: "competitor",
      competitorId: id,
      targetVersion: 1,
      digestKeyId: "test-v1",
      requestDigest: "b".repeat(64),
    };
    expect(
      researchPlan("competitor_ads", [
        { ...child, competitorId: id.toUpperCase() },
      ]),
    ).toEqual(researchPlan("competitor_ads", [child]));
    expect(
      researchReservationIntent({ ...acceptance, jobId: id.toUpperCase() }, [
        source,
      ]),
    ).toBe(researchReservationIntent({ ...acceptance, jobId: id }, [source]));
  });

  it("matches the independently generated canonical JSON SHA256 vector", () => {
    // Python json.dumps(sort_keys=True,separators=(',',':')) + hashlib.sha256.
    const plan = researchPlan("customer_sources", [source]);
    expect(plan.planHash).toBe(
      "7528b52bc2d1edf6c35e01f14582efe05519dd9e97ee9f0896ddbeb4ff931298",
    );
    expect(Object.isFrozen(plan.children[0])).toBe(true);
    expect(Object.isFrozen(plan.children)).toBe(true);
  });

  it.each(
    [
      [],
      [{ ...source, ordinal: 1 }],
      [source, source],
      [{ ...source, rawQuery: "must not persist" }],
      [{ ...source, queryDigest: "not-a-digest" }],
      [{ ...source, provider: "other" }],
      [{ ...source, adapterProtocol: "unknown" }],
      [{ ...source, competitorId: acceptance.jobId }],
      Array.from({ length: 11 }, (_, ordinal) => ({ ...source, ordinal })),
    ].map((children) => ({ children })),
  )(
    "rejects incomplete, enlarged, or content-bearing plans",
    ({ children }) => {
      expect(() => researchPlan("customer_sources", children)).toThrow(
        "invalid_research_plan",
      );
    },
  );

  it("does not let a target/provider family change beneath a commitment", () => {
    expect(() => researchPlan("competitor_ads", [source])).toThrow();
    const competitor = {
      ordinal: 0,
      provider: "meta_ad_library",
      adapterProtocol: "meta-ad-library/v1",
      targetKind: "competitor",
      competitorId: acceptance.jobId,
      targetVersion: 1,
      digestKeyId: "test-v1",
      requestDigest: "b".repeat(64),
    };
    expect(() => researchPlan("customer_sources", [competitor])).toThrow();
    const original = researchPlan("competitor_ads", [competitor]);
    expect(
      researchPlan("competitor_ads", [{ ...competitor, targetVersion: 2 }])
        .planHash,
    ).not.toBe(original.planHash);
  });

  it("derives count and hash rather than accepting caller proof fields", () => {
    const intent = JSON.parse(researchReservationIntent(acceptance, [source]));
    expect(intent).toMatchObject({ plannedCount: 1, provider: "tavily" });
    for (const extra of [
      { planHash: "d".repeat(64) },
      { plannedCount: 10 },
      { rawQuery: "private" },
      { units: 20 },
      { type: "customer_analysis" },
    ])
      expect(() =>
        researchReservationIntent({ ...acceptance, ...extra }, [source]),
      ).toThrow("invalid_research_plan");
  });

  it("separates semantic, request, and query digests without retaining text", () => {
    const key = { id: "test-v1", secret: "fixture-only-secret" };
    const text = "private source query";
    const facts = sourceResearchDigests("customer_sources", text, key);
    expect(
      new Set([facts.semanticScopeHash, facts.queryDigest, facts.requestDigest])
        .size,
    ).toBe(3);
    expect(JSON.stringify(facts)).not.toContain(text);
    expect(JSON.stringify(facts)).not.toContain(key.secret);
    expect(
      sourceResearchDigests("customer_sources", `  ${text}  `, key),
    ).toEqual(facts);
    expect(
      sourceResearchDigests("trend_sources", text, key).semanticScopeHash,
    ).not.toBe(facts.semanticScopeHash);
    expect(
      sourceResearchDigests("customer_sources", text, {
        ...key,
        secret: "different",
      }).semanticScopeHash,
    ).not.toBe(facts.semanticScopeHash);
    expect(() => sourceResearchDigests("customer_sources", "ab", key)).toThrow(
      "invalid_search_query",
    );
    expect(() =>
      sourceResearchDigests("customer_sources", text, {
        id: "test-v1",
        secret: "",
      }),
    ).toThrow("research_digest_key_unavailable");
  });
});
