import { describe, expect, it } from "vitest";
import {
  competitorResearchDigests,
  competitorResearchPlan,
  competitorResearchScope,
  researchPlan,
  researchRequestDigests,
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

describe("permanent request and single-competitor digest domains", () => {
  const key = {
    id: "vector",
    secret: "AAECAwQFBgcICQoLDA0ODxAREhMUFRYXGBkaGxwdHh8",
  };
  const clientKey = "request-key-00001";
  const competitorId = "aaaaaaaa-bbbb-4ccc-8ddd-eeeeeeeeeeee";
  const input = {
    competitorId,
    targetVersion: 7,
    metaPageId: "123456",
    apiVersion: "v23.0",
    countries: ["AU", "US"],
  };
  it("matches independent Python canonical-json/HMAC UTF8 vectors", () => {
    expect(
      researchRequestDigests(
        clientKey,
        { type: "customer_sources", query: "coffee cafes" },
        key,
      ),
    ).toEqual({
      keyId: "vector",
      requestKeyDigest:
        "15f43d2a99e100e08a935aa9dc55e4d3a6b63c4196485711d0588c4681dbb562",
      commandDigest:
        "65386cabc3e310f843238925a1dccf64e708a4311c75ed36d6647ea8ce6f28e6",
    });
    expect(
      researchRequestDigests(
        clientKey,
        { type: "competitor_ads", competitorIds: [competitorId] },
        key,
      ).commandDigest,
    ).toBe("e8ee74876920be8115fe90ffd06f7e92f35a62a4f707207e657491290537fc04");
    expect(competitorResearchDigests(input, key)).toEqual({
      keyId: "vector",
      semanticScopeHash:
        "d23a743e7d05e0ec009f42bbd46babfff9461c14a5979eda21b8d6764dbc4ab2",
      requestDigest:
        "ab2653657df53ec45ff336b0d445656422d3f711f8641104651f6dcc0b96ea59",
    });
  });
  it("normalizes existing query trim/UUID case without conflating distinct provider query bytes", () => {
    const command = { type: "customer_sources", query: "coffee cafes" };
    expect(
      researchRequestDigests(
        clientKey,
        { ...command, query: "  coffee cafes  " },
        key,
      ),
    ).toEqual(researchRequestDigests(clientKey, command, key));
    expect(
      researchRequestDigests(
        clientKey,
        { type: "competitor_ads", competitorIds: [competitorId.toUpperCase()] },
        key,
      ),
    ).toEqual(
      researchRequestDigests(
        clientKey,
        { type: "competitor_ads", competitorIds: [competitorId] },
        key,
      ),
    );
    expect(
      competitorResearchDigests(
        { ...input, competitorId: competitorId.toUpperCase() },
        key,
      ),
    ).toEqual(competitorResearchDigests(input, key));
    const ascii = sourceResearchDigests("customer_sources", "coffee", key),
      unicode = sourceResearchDigests("customer_sources", "ｃｏｆｆｅｅ", key);
    expect(unicode.semanticScopeHash).toBe(ascii.semanticScopeHash);
    expect(unicode.requestDigest).not.toBe(ascii.requestDigest);
    expect(
      researchRequestDigests(
        clientKey,
        { ...command, query: "ｃｏｆｆｅｅ" },
        key,
      ).commandDigest,
    ).not.toBe(
      researchRequestDigests(clientKey, { ...command, query: "coffee" }, key)
        .commandDigest,
    );
  });
  it("does not change semantic competitor scope when actual provider request or target version changes", () => {
    const original = competitorResearchDigests(input, key);
    for (const change of [
      { targetVersion: 8 },
      { metaPageId: "654321" },
      { apiVersion: "v24.0" },
      { countries: ["US", "AU"] },
      { countries: ["au", "US"] },
    ]) {
      const changed = competitorResearchDigests({ ...input, ...change }, key);
      expect(changed.semanticScopeHash).toBe(original.semanticScopeHash);
      expect(changed.requestDigest).not.toBe(original.requestDigest);
    }
    expect(
      competitorResearchDigests(
        { ...input, competitorId: acceptance.jobId },
        key,
      ).semanticScopeHash,
    ).not.toBe(original.semanticScopeHash);
  });
  it("keeps request key exact, body changes separate, and returned commitments content-free", () => {
    const body = { type: "customer_sources", query: "coffee cafes" };
    const original = researchRequestDigests(clientKey, body, key);
    expect(
      researchRequestDigests(clientKey.toUpperCase(), body, key)
        .requestKeyDigest,
    ).not.toBe(original.requestKeyDigest);
    const changed = researchRequestDigests(
      clientKey,
      { ...body, query: "different query" },
      key,
    );
    expect(changed.requestKeyDigest).toBe(original.requestKeyDigest);
    expect(changed.commandDigest).not.toBe(original.commandDigest);
    expect(JSON.stringify(original)).not.toContain(clientKey);
    expect(JSON.stringify(original)).not.toContain(body.query);
    expect(JSON.stringify(original)).not.toContain(key.secret);
    expect(Object.isFrozen(original)).toBe(true);
  });
  it.each([
    "a".repeat(15),
    "a".repeat(129),
    " a".repeat(8),
    `${"a".repeat(15)}\n`,
    `${"a".repeat(15)}é`,
    `${"a".repeat(15)}\x7f`,
  ])("rejects invalid exact client key", (value) => {
    expect(() =>
      researchRequestDigests(
        value,
        { type: "customer_sources", query: "coffee" },
        key,
      ),
    ).toThrow();
  });
  it("accepts exact request-key/query boundaries and preserves existing raw query ceiling", () => {
    for (const size of [16, 128])
      expect(() =>
        researchRequestDigests(
          "!".repeat(size),
          { type: "customer_sources", query: "abc" },
          key,
        ),
      ).not.toThrow();
    expect(() =>
      researchRequestDigests(
        clientKey,
        { type: "trend_sources", query: "x".repeat(500) },
        key,
      ),
    ).not.toThrow();
    for (const query of ["ab", "x".repeat(501), `${" ".repeat(500)}abc`])
      expect(() =>
        researchRequestDigests(
          clientKey,
          { type: "customer_sources", query },
          key,
        ),
      ).toThrow();
  });
  it.each([
    { type: "customer_analysis", query: "coffee" },
    { type: "trends", query: "coffee" },
    { type: "competitor_ads", competitorIds: [] },
    { type: "competitor_ads", competitorIds: ["invalid"] },
    {
      type: "competitor_ads",
      competitorIds: [
        "aaaaaaaa-bbbb-4ccc-8ddd-eeeeeeeeeeee",
        "AAAAAAAA-BBBB-4CCC-8DDD-EEEEEEEEEEEE",
      ],
    },
    { type: "customer_sources", query: "coffee", generation: 2 },
    {
      type: "customer_sources",
      query: "coffee",
      configRevision: "server-config",
    },
    {
      type: "competitor_ads",
      competitorIds: ["aaaaaaaa-bbbb-4ccc-8ddd-eeeeeeeeeeee"],
      targetVersion: 2,
    },
  ])("rejects commands outside the closed user scope", (command) =>
    expect(() => researchRequestDigests(clientKey, command, key)).toThrow(),
  );
  it("bounds internal country hashing resources without normalizing or claiming ISO validation", () => {
    expect(() =>
      competitorResearchDigests(
        { ...input, countries: Array(256).fill("not-an-ISO-country") },
        key,
      ),
    ).not.toThrow();
    expect(() =>
      competitorResearchDigests({ ...input, countries: ["x".repeat(64)] }, key),
    ).not.toThrow();
    for (const countries of [Array(257).fill("AU"), ["x".repeat(65)], [""]])
      expect(() =>
        competitorResearchDigests({ ...input, countries }, key),
      ).toThrow();
  });

  it.each([
    { targetVersion: 0 },
    { targetVersion: 1.5 },
    { targetVersion: 2147483648 },
    { metaPageId: "invalid" },
    { apiVersion: "unknown" },
    { countries: [] },
    { accessToken: "never-accepted" },
    { limit: 101 },
    { competitorIds: ["extra"] },
  ])("rejects invalid or caller-expanded provider request", (change) =>
    expect(() =>
      competitorResearchDigests({ ...input, ...change }, key),
    ).toThrow(),
  );
});

describe("deterministic multi-competitor plans", () => {
  const key = { id: "test-v1", secret: "fixture-only-secret" };
  const ids = Array.from(
    { length: 11 },
    (_, index) =>
      `aaaaaaaa-bbbb-4ccc-8ddd-${(index + 1).toString(16).padStart(12, "0")}`,
  );
  const target = (competitorId: string, targetVersion = 1) => ({
    competitorId,
    targetVersion,
    metaPageId: "123456",
    apiVersion: "v23.0",
    countries: ["AU", "US"],
  });
  const command = (competitorIds: string[]) => ({
    type: "competitor_ads",
    competitorIds,
  });

  it("binds reviewed versions to command identity while keeping the same unresolved scope", () => {
    const selected = ids.slice(0, 2),
      [a, b, c] = ids;
    const digest = (expectedVersions: unknown, inputs = selected) =>
      researchRequestDigests(
        "request-key-00001",
        { ...command(inputs), expectedVersions },
        key,
      );
    const current = digest({ [a]: 3, [b]: 2 });
    expect(digest({ [b]: 2, [a]: 3 }, [...selected].reverse())).toEqual(
      current,
    );
    const changed = digest({ [a]: 4, [b]: 2 });
    expect(changed.requestKeyDigest).toBe(current.requestKeyDigest);
    expect(changed.commandDigest).not.toBe(current.commandDigest);
    expect(current.commandDigest).not.toBe(
      researchRequestDigests("request-key-00001", command(selected), key)
        .commandDigest,
    );
    for (const invalid of [
      null,
      {},
      { [a]: 3 },
      { [a]: 3, [c]: 2 },
      { [a]: 3, [b]: 2, [c]: 1 },
      { [a.toUpperCase()]: 3, [b]: 2 },
      ...[0, -1, 1.1, "2", 2147483648, null].map((value) => ({
        [a]: value,
        [b]: 2,
      })),
    ]) {
      expect(() => digest(invalid)).toThrow();
    }
  });

  it("matches independent Python HMAC vectors for a sorted competitor set", () => {
    // Python json.dumps(sort_keys=True,separators=(',',':')) + hmac.sha256.
    const selected = ids.slice(0, 2);
    expect(
      researchRequestDigests(
        "request-key-00001",
        command([...selected].reverse()),
        key,
      ).commandDigest,
    ).toBe("1ea4f5632812d99d7b115d30492e033fe51b8115fbe1cb5df00c63ea51782143");
    expect(
      competitorResearchScope([...selected].reverse(), key).semanticScopeHash,
    ).toBe("eda9ef874eaad229f159e070bd203f5e0aae9ae002d215ed042a3cd7b82d5624");
    const original = researchRequestDigests(
      "request-key-00001",
      command(selected),
      key,
    );
    const renamed = researchRequestDigests(
      "request-key-00001",
      command(selected),
      { ...key, id: "renamed-key" },
    );
    expect(renamed.commandDigest).toBe(original.commandDigest);
    expect(renamed.requestKeyDigest).toBe(original.requestKeyDigest);
    const rotated = researchRequestDigests(
      "request-key-00001",
      command(selected),
      { ...key, secret: "rotated-secret" },
    );
    expect(rotated.commandDigest).not.toBe(original.commandDigest);
    expect(rotated.requestKeyDigest).not.toBe(original.requestKeyDigest);
  });

  it.each([1, 2, 10])(
    "accepts %i distinct targets and gives permutations the same command identity",
    (size) => {
      const selected = ids.slice(0, size);
      const reversed = [...selected].reverse().map((id) => id.toUpperCase());
      expect(
        researchRequestDigests("request-key-00001", command(reversed), key),
      ).toEqual(
        researchRequestDigests("request-key-00001", command(selected), key),
      );
      const plan = competitorResearchPlan(
        reversed.map((id, index) => target(id, size - index)),
        key,
      );
      expect(plan).toEqual(
        competitorResearchPlan(
          selected.map((id, index) => target(id, index + 1)),
          key,
        ),
      );
      expect(plan.competitorIds).toEqual(selected);
      expect(plan.plannedCount).toBe(size);
      expect(plan.children.map((child) => child.ordinal)).toEqual(
        Array.from({ length: size }, (_, ordinal) => ordinal),
      );
      expect(plan.children.map((child) => child.competitorId)).toEqual(
        selected,
      );
      for (const [index, child] of plan.children.entries()) {
        expect(child.requestDigest).toBe(
          competitorResearchDigests(
            target(selected[index] ?? "", index + 1),
            key,
          ).requestDigest,
        );
      }
      expect(Object.isFrozen(plan)).toBe(true);
      expect(Object.isFrozen(plan.competitorIds)).toBe(true);
      expect(Object.isFrozen(plan.children[0])).toBe(true);
    },
  );

  it.each(
    [
      [],
      ids,
      [ids[0], ids[0]],
      [ids[0], ids[0]?.toUpperCase()],
      ["invalid"],
    ].map((selected) => ({ selected })),
  )("rejects invalid competitor sets everywhere", ({ selected }) => {
    expect(() =>
      researchRequestDigests(
        "request-key-00001",
        { type: "competitor_ads", competitorIds: selected },
        key,
      ),
    ).toThrow("invalid_research_plan");
    expect(() => competitorResearchScope(selected, key)).toThrow(
      "invalid_research_plan",
    );
    expect(() =>
      competitorResearchPlan(
        selected.map((id) => target(id ?? "")),
        key,
      ),
    ).toThrow("invalid_research_plan");
  });

  it.each([1, 2])(
    "rejects duplicate normalized competitors even with unique digests and target version %i",
    (version) => {
      const competitorId = ids[0] ?? "";
      const first = {
        ordinal: 0,
        provider: "meta_ad_library",
        adapterProtocol: "meta-ad-library/v1",
        targetKind: "competitor",
        competitorId,
        targetVersion: 1,
        digestKeyId: key.id,
        requestDigest: "a".repeat(64),
      };
      expect(() =>
        researchPlan("competitor_ads", [
          first,
          {
            ...first,
            ordinal: 1,
            competitorId: competitorId.toUpperCase(),
            targetVersion: version,
            requestDigest: "b".repeat(64),
          },
        ]),
      ).toThrow("invalid_research_plan");
      expect(() =>
        competitorResearchPlan(
          [target(competitorId), target(competitorId.toUpperCase(), version)],
          key,
        ),
      ).toThrow("invalid_research_plan");
    },
  );

  it("preserves singleton scope/plan and key rotation semantics", () => {
    const input = target(ids[0] ?? "");
    const facts = competitorResearchDigests(input, key);
    const plan = competitorResearchPlan([input], key);
    expect(plan.semanticScopeHash).toBe(facts.semanticScopeHash);
    expect(plan.planHash).toBe(
      researchPlan("competitor_ads", [
        {
          ordinal: 0,
          provider: "meta_ad_library",
          adapterProtocol: "meta-ad-library/v1",
          targetKind: "competitor",
          competitorId: input.competitorId,
          targetVersion: input.targetVersion,
          digestKeyId: key.id,
          requestDigest: facts.requestDigest,
        },
      ]).planHash,
    );
    const renamed = competitorResearchPlan([input], {
      ...key,
      id: "renamed-key",
    });
    expect(renamed.semanticScopeHash).toBe(plan.semanticScopeHash);
    expect(renamed.children[0]?.requestDigest).toBe(
      plan.children[0]?.requestDigest,
    );
    expect(renamed.planHash).not.toBe(plan.planHash);
    const rotated = competitorResearchPlan([input], {
      ...key,
      secret: "rotated-secret",
    });
    expect(rotated.semanticScopeHash).not.toBe(plan.semanticScopeHash);
    expect(rotated.children[0]?.requestDigest).not.toBe(
      plan.children[0]?.requestDigest,
    );
  });

  it("keeps semantic set identity stable while exact provider commitments change", () => {
    const inputs = ids.slice(0, 2).map((id) => target(id));
    const original = competitorResearchPlan(inputs, key);
    for (const change of [{ targetVersion: 2 }, { metaPageId: "654321" }]) {
      const changed = competitorResearchPlan(
        inputs.map((input, index) =>
          index === 0 ? { ...input, ...change } : input,
        ),
        key,
      );
      expect(changed.semanticScopeHash).toBe(original.semanticScopeHash);
      expect(changed.planHash).not.toBe(original.planHash);
      expect(changed.children[1]).toEqual(original.children[1]);
    }
    for (const change of [
      { apiVersion: "v24.0" },
      { countries: ["US", "AU"] },
      { countries: ["au", "US"] },
    ]) {
      const changed = competitorResearchPlan(
        inputs.map((input) => ({ ...input, ...change })),
        key,
      );
      expect(changed.semanticScopeHash).toBe(original.semanticScopeHash);
      expect(changed.children[0]?.requestDigest).not.toBe(
        original.children[0]?.requestDigest,
      );
      expect(() =>
        competitorResearchPlan([inputs[0], { ...inputs[1], ...change }], key),
      ).toThrow("invalid_research_plan");
    }
    expect(
      competitorResearchScope([...ids.slice(0, 2)].reverse(), key)
        .semanticScopeHash,
    ).toBe(original.semanticScopeHash);
    expect(JSON.stringify(original)).not.toContain("123456");
    expect(JSON.stringify(original)).not.toContain(key.secret);
    expect(() =>
      competitorResearchPlan([{ ...inputs[0], accessToken: "secret" }], key),
    ).toThrow("invalid_research_plan");
  });
});
