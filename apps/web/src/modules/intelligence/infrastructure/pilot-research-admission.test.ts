import type { SQL } from "drizzle-orm";
import { PgDialect } from "drizzle-orm/pg-core";
import { describe, expect, it, vi } from "vitest";
import type { WorkspaceContext } from "@/lib/auth/workspace";
import type { AppTx } from "@/lib/db";
import type {
  PilotPreparedResearchReservation,
  PilotResearchPorts,
} from "@/modules/billing/application/pilot-ports";
import { withResearchAdmissionScope } from "@/modules/billing/infrastructure/pilot-research-scope";
import { parseResearchKeyring } from "../application/pilot-research-keyring";
import {
  competitorResearchPlan,
  researchRequestDigests,
} from "../application/pilot-research-plan";
import {
  admitPilotCompetitorResearch,
  admitPilotSourceResearch,
} from "./pilot-research-admission";

const workspace = "10000000-0000-4000-8000-000000000001",
  actorId = "10000000-0000-4000-8000-000000000002",
  job = "10000000-0000-4000-8000-000000000003",
  grant = "10000000-0000-4000-8000-000000000004";
const current = {
  workspaceId: workspace,
  actor: { userId: actorId, clerkUserId: "synthetic", sessionId: "synthetic" },
  role: "owner",
} as WorkspaceContext;
const competitorIds = [
  "aaaaaaaa-bbbb-4ccc-8ddd-eeeeeeeeeee1",
  "aaaaaaaa-bbbb-4ccc-8ddd-eeeeeeeeeee2",
];
const old = Buffer.alloc(32, 1).toString("base64url"),
  active = Buffer.alloc(32, 2).toString("base64url");
function fixture() {
  const ring = parseResearchKeyring(
    JSON.stringify({ active, retained: [old] }),
  );
  const command = {
      type: "customer_sources" as "customer_sources" | "trend_sources",
      query: "private source query",
    },
    requestKey = "research-request-key-0001";
  const oldDigest = researchRequestDigests(requestKey, command, ring.keys[1]);
  const binding = {
    digest_key_id: oldDigest.keyId,
    request_key_digest: oldDigest.requestKeyDigest,
    command_digest: oldDigest.commandDigest,
    job_id: job,
    state: "bound",
  };
  const options = {
    owner: true,
    member: true,
    grantAvailable: true,
    requestMissing: [false, false],
    scopeMissing: false,
    semanticDuplicate: false,
    replays: [[] as unknown[], [] as unknown[]],
    generation: 1,
    failAt: "",
    billingReplay: false,
    badPrepared: false,
    competitors: competitorIds.map((id, index) => ({
      id,
      version: index + 2,
      meta_page_id: `${123456 + index}`,
    })),
    status: {
      id: job,
      requested_by: actorId,
      type: command.type as
        | "customer_sources"
        | "trend_sources"
        | "competitor_ads",
      state: "cancelled",
      accounting_protocol: "pilot_research_v1",
    },
  };
  const events: string[] = [],
    queries: { sql: string; params: unknown[] }[] = [],
    receipts: unknown[] = [];
  let coverageIndex = 0,
    replayIndex = 0,
    selectIndex = 0,
    token: PilotPreparedResearchReservation | undefined;
  function event(name: string) {
    events.push(name);
    if (options.failAt === name) throw Error("controlled failure");
  }
  const execute = vi.fn(async (statement: SQL) => {
    const q = new PgDialect().sqlToQuery(statement);
    queries.push(q);
    if (q.sql.includes("identity_workspaces")) {
      event("identity-lock");
      return [];
    }
    if (q.sql.includes("NOT(digest_key_id")) {
      event("request-coverage");
      return [{ found: options.requestMissing[coverageIndex++] }];
    }
    if (q.sql.includes("WITH candidates(digest_key_id")) {
      event("request-replay");
      return options.replays[replayIndex++];
    }
    if (q.sql.includes("SELECT j.id")) {
      event("status");
      return [options.status];
    }
    if (q.sql.includes("NOT(scope_key_id")) {
      event("scope-coverage");
      return [{ found: options.scopeMissing }];
    }
    if (q.sql.includes("WITH candidates(scope_key_id")) {
      event("scope-duplicate");
      return [{ found: options.semanticDuplicate }];
    }
    const table = q.sql.match(/INSERT INTO ([a-z_]+)/)?.[1];
    if (table) {
      event(table);
      return [];
    }
    throw Error("unrecognized controlled SQL");
  });
  const tx = {
    execute,
    select: () => ({
      from: () => ({
        where: () => ({
          limit: async () => {
            event("identity-read");
            return selectIndex++ === 0
              ? [{ id: workspace, ownerUserId: options.owner ? actorId : job }]
              : options.member
                ? [{ userId: actorId }]
                : [];
          },
        }),
      }),
    }),
  } as unknown as AppTx;
  const repository = {
    // This unit fixture isolates the existing admission/terminal protocol. The
    // dedicated erasure adapter and canonical native suite own suppression proof.
    requireContentAvailable: vi.fn(async () => {}),
    lockWorkspace: vi.fn(async (wid, actualTx) => {
      expect(wid).toBe(workspace);
      expect(actualTx).toBe(tx);
      event("intelligence-lock");
    }),
    currentGeneration: vi.fn(async (actualTx, wid) => {
      expect(actualTx).toBe(tx);
      expect(wid).toBe(workspace);
      event("generation");
      return options.generation;
    }),
    researchCompetitorInputs: vi.fn(async (actualTx, wid, ids) => {
      expect(actualTx).toBe(tx);
      expect(wid).toBe(workspace);
      expect(ids).toEqual([...ids].sort());
      event("competitor-inputs");
      return options.competitors;
    }),
    saveReceipt: vi.fn(async (actualTx, receipt) => {
      expect(actualTx).toBe(tx);
      event("receipt");
      receipts.push(receipt);
    }),
  };
  const ports: PilotResearchPorts = {
    async withAdmissionInTransaction(actualTx, owner, run) {
      expect(actualTx).toBe(tx);
      expect(owner.workspaceId).toBe(workspace);
      event("billing-prefix");
      if (!options.grantAvailable) throw Error("grant unavailable");
      return withResearchAdmissionScope({
        tx,
        owner,
        grantId: grant,
        policyHash: "a".repeat(64),
        prepare: async (input) => {
          event("prepare");
          if (options.billingReplay)
            return {
              kind: "replay" as const,
              receipt: {
                reservationId: job,
                state: "held" as const,
                policyHash: "a".repeat(64),
                intentHash: "b".repeat(64),
              },
            };
          return {
            kind: "new" as const,
            record: input,
            intentHash: "b".repeat(64),
          };
        },
        commit: async (_record, reservationId, assertActive) => {
          assertActive();
          event("billing-commit");
          event("billing-audit");
          return {
            reservationId,
            state: "held" as const,
            policyHash: "a".repeat(64),
            intentHash: "b".repeat(64),
          };
        },
        run: (scope) =>
          run({
            prepareInTransaction: async (...args) => {
              const result = await scope.prepareInTransaction(...args);
              if (result.kind === "prepared") {
                token = result.prepared;
                if (options.badPrepared)
                  return {
                    ...result,
                    prepared: { ...token, workspaceId: job },
                  };
              }
              return result;
            },
            commitInTransaction: async (...args) => {
              expect(args[2]).toBe(token);
              return scope.commitInTransaction(...args);
            },
          }),
      });
    },
    async withTerminalInTransaction() {
      throw Error("terminal forbidden");
    },
  };
  const audit = vi.fn(async (actualTx, eventInput) => {
    expect(actualTx).toBe(tx);
    expect(eventInput).toMatchObject({
      workspaceId: workspace,
      actorUserId: actorId,
      actorKind: "user",
      action: "intelligence.research.queued",
      metadata: { outcome: "queued" },
    });
    event("queued-audit");
  });
  const input = {
    tx,
    current,
    keyring: ring,
    ports,
    command,
    requestKey,
    config: {
      metaReady: false,
      tavilyReady: true,
      analysisReady: false,
      workerReady: true,
      privacyReady: true,
      maxCompetitors: 1,
    },
    configRevision: "c".repeat(64),
    repository,
    audit,
  };
  return {
    options,
    events,
    queries,
    receipts,
    binding,
    input,
    run: () => admitPilotSourceResearch(input),
  };
}

describe("controlled source research admission (no native transaction proof)", () => {
  it("orders exact producer family/receipt before Billing commit/audit using actual prepared token", async () => {
    const f = fixture(),
      result = await f.run();
    expect(result).toMatchObject({
      type: "customer_sources",
      state: "queued",
      deduplicated: false,
    });
    expect(f.events).toEqual([
      "identity-lock",
      "identity-read",
      "identity-read",
      "request-coverage",
      "request-replay",
      "billing-prefix",
      "intelligence-lock",
      "request-coverage",
      "request-replay",
      "scope-coverage",
      "scope-duplicate",
      "generation",
      "prepare",
      "intelligence_research_jobs",
      "intelligence_pilot_research_operations",
      "intelligence_research_children",
      "intelligence_research_request_bindings",
      "receipt",
      "billing-commit",
      "billing-audit",
      "queued-audit",
    ]);
    expect(f.queries.filter((q) => q.sql.includes("INSERT INTO"))).toHaveLength(
      4,
    );
    const jobInsert = f.queries.find((q) =>
      q.sql.includes("INSERT INTO intelligence_research_jobs"),
    );
    if (!jobInsert) throw new Error("job insertion missing");
    expect(jobInsert.params).toContain(result.id);
    expect(jobInsert.params).toContain("pilot_research_v1");
    expect(jobInsert.params).toContain(
      JSON.stringify([{ query: f.input.command.query }]),
    );
    expect(JSON.stringify(f.receipts)).not.toContain(f.input.requestKey);
    expect(JSON.stringify(f.receipts)).not.toContain(f.input.command.query);
    expect(f.receipts[0]).toMatchObject({
      operation: "research.create",
      result: { id: result.id, outcome: "queued" },
      state: "committed",
    });
    expect(
      f.queries
        .slice(1)
        .map((q) => q.sql)
        .join(" "),
    ).not.toMatch(
      /UPDATE intelligence_research_jobs|DELETE|expires_at|FOR UPDATE/i,
    );
  });
  it("replays retained-key original status without grant/provider/config readiness or TTL receipt access", async () => {
    const f = fixture();
    f.options.replays[0] = [f.binding];
    f.options.grantAvailable = false;
    f.input.config.tavilyReady = false;
    f.input.config.workerReady = false;
    f.input.config.privacyReady = false;
    f.input.configRevision = "invalid";
    expect(await f.run()).toEqual({
      id: job,
      type: "customer_sources",
      state: "cancelled",
      deduplicated: true,
    });
    expect(f.events).toEqual([
      "identity-lock",
      "identity-read",
      "identity-read",
      "request-coverage",
      "request-replay",
      "status",
    ]);
    expect(f.receipts).toHaveLength(0);
  });
  it("rechecks replay after prefix and returns without prepare even with invalid current config", async () => {
    const f = fixture();
    f.options.replays[1] = [f.binding];
    f.input.configRevision = "invalid";
    expect((await f.run()).deduplicated).toBe(true);
    expect(f.events).toContain("intelligence-lock");
    expect(f.events).not.toContain("prepare");
  });
  it.each(["owner", "member"] as const)(
    "revalidates current Identity %s before any producer or Billing reads",
    async (flag) => {
      const f = fixture();
      f.options[flag] = false;
      await expect(f.run()).rejects.toThrow();
      expect(f.events).not.toContain("request-coverage");
      expect(f.events).not.toContain("billing-prefix");
    },
  );
  it.each([0, 1])(
    "fails closed when retained request keys are missing at pass %i",
    async (pass) => {
      const f = fixture();
      f.options.requestMissing[pass] = true;
      await expect(f.run()).rejects.toThrow(
        "research_retained_request_key_missing",
      );
      expect(f.events).not.toContain("prepare");
    },
  );
  it.each([
    "scrubbed",
    "conflict",
    "ambiguous",
    "foreign-key",
    "missing-status",
  ])("blocks %s durable binding without preparation", async (kind) => {
    const f = fixture();
    f.options.replays[0] = [f.binding];
    if (kind === "scrubbed")
      f.options.replays[0] = [
        { ...f.binding, state: "scrubbed", command_digest: null },
      ];
    if (kind === "conflict")
      f.options.replays[0] = [{ ...f.binding, command_digest: "f".repeat(64) }];
    if (kind === "ambiguous") f.options.replays[0] = [f.binding, f.binding];
    if (kind === "foreign-key")
      f.options.replays[0] = [
        { ...f.binding, request_key_digest: "f".repeat(64) },
      ];
    if (kind === "missing-status") f.options.status.requested_by = job;
    await expect(f.run()).rejects.toThrow();
    expect(f.events).not.toContain("billing-prefix");
    expect(f.events).not.toContain("prepare");
  });
  it.each(["scopeMissing", "semanticDuplicate"] as const)(
    "blocks %s across retained keys even for cancelled/failed unknown jobs",
    async (flag) => {
      const f = fixture();
      f.options[flag] = true;
      await expect(f.run()).rejects.toThrow();
      expect(f.events).not.toContain("prepare");
      const scopes = f.queries.filter((q) =>
        q.sql.includes("intelligence_pilot_research_operations"),
      );
      expect(
        scopes.every((q) => q.sql.includes("final_revision_id IS NULL")),
      ).toBe(true);
      expect(scopes.every((q) => !q.sql.includes("state="))).toBe(true);
    },
  );
  it.each(["tavilyReady", "workerReady", "privacyReady"] as const)(
    "blocks new work with %s false before prepare",
    async (field) => {
      const f = fixture();
      f.input.config[field] = false;
      await expect(f.run()).rejects.toThrow("research_admission_unavailable");
      expect(f.events).not.toContain("prepare");
    },
  );
  it.each([0, -1, 1.5, 2147483648])(
    "rejects invalid generation %i",
    async (generation) => {
      const f = fixture();
      f.options.generation = generation;
      await expect(f.run()).rejects.toThrow();
      expect(f.events).not.toContain("prepare");
    },
  );
  it("rejects new invalid config revision before generation/preparation", async () => {
    const f = fixture();
    f.input.configRevision = "invalid";
    await expect(f.run()).rejects.toThrow();
    expect(f.events).not.toContain("generation");
  });
  it.each(["billingReplay", "badPrepared"] as const)(
    "does not adopt %s or write a family",
    async (flag) => {
      const f = fixture();
      f.options[flag] = true;
      await expect(f.run()).rejects.toThrow();
      expect(f.queries.some((q) => q.sql.includes("INSERT INTO"))).toBe(false);
    },
  );
  it.each([
    "intelligence_research_jobs",
    "intelligence_pilot_research_operations",
    "intelligence_research_children",
    "intelligence_research_request_bindings",
    "receipt",
    "billing-commit",
    "queued-audit",
  ])(
    "propagates %s failure to outer transaction, with no later action",
    async (failAt) => {
      const f = fixture();
      f.options.failAt = failAt;
      await expect(f.run()).rejects.toThrow("controlled failure");
      expect(f.events.at(-1)).toBe(failAt);
    },
  );
  it("supports trend sources without opening Meta or synthesis", async () => {
    const f = fixture();
    f.input.command.type = "trend_sources";
    expect((await f.run()).type).toBe("trend_sources");
    for (const type of ["competitor_ads", "customer_analysis", "trends"]) {
      const g = fixture();
      await expect(
        admitPilotSourceResearch({
          ...g.input,
          command: { type, query: "query" },
        }),
      ).rejects.toThrow("invalid_research_command");
      expect(g.events).toHaveLength(0);
    }
  });
  it("rejects mutable keyrings without database effects", async () => {
    const f = fixture();
    const changed = {
      ...f.input.keyring,
      active: { ...f.input.keyring.active, secret: old },
    };
    await expect(
      admitPilotSourceResearch({ ...f.input, keyring: changed }),
    ).rejects.toThrow("research_keyring_unavailable");
    expect(f.events).toHaveLength(0);
  });
  it("rejects a frozen same-ID changed-secret keyring before database effects", async () => {
    const f = fixture();
    const active = Object.freeze({ ...f.input.keyring.active, secret: old });
    const changed = Object.freeze({ active, keys: Object.freeze([active]) });
    await expect(
      admitPilotSourceResearch({ ...f.input, keyring: changed }),
    ).rejects.toThrow("research_keyring_unavailable");
    expect(f.events).toHaveLength(0);
  });
});

it("rejects unavailable erasure content dependency before preparing or committing a new hold", async () => {
  const f = fixture();
  f.input.repository.requireContentAvailable.mockRejectedValueOnce(
    Error("erasure_required_key_unavailable"),
  );
  await expect(f.run()).rejects.toThrow("erasure_required_key_unavailable");
  expect(f.events).not.toContain("billing-commit");
  expect(f.receipts).toHaveLength(0);
});

function competitorFixture() {
  const f = fixture();
  const command = {
    type: "competitor_ads",
    competitorIds: [...competitorIds].reverse().map((id) => id.toUpperCase()),
  };
  const input = {
    ...f.input,
    command,
    apiVersion: "v23.0",
    countries: ["AU", "US"],
  };
  input.config.metaReady = true;
  input.config.tavilyReady = false;
  input.config.maxCompetitors = 10;
  f.options.status.type = "competitor_ads";
  const digest = researchRequestDigests(
    input.requestKey,
    command,
    input.keyring.keys[1],
  );
  const binding = {
    ...f.binding,
    digest_key_id: digest.keyId,
    request_key_digest: digest.requestKeyDigest,
    command_digest: digest.commandDigest,
  };
  return {
    ...f,
    input,
    binding,
    run: () => admitPilotCompetitorResearch(input),
  };
}

describe("controlled multi-competitor admission", () => {
  it.each([true, false])(
    "checks reviewed target versions before a hold, changed %s",
    async (changed) => {
      const f = competitorFixture();
      const expectedVersions = Object.fromEntries(
        f.options.competitors.map(({ id, version }) => [id, version]),
      );
      if (changed) f.options.competitors[0].version++;
      const run = admitPilotCompetitorResearch({
        ...f.input,
        command: { ...f.input.command, expectedVersions },
      });
      if (changed) {
        await expect(run).rejects.toThrow("research_competitor_inputs_changed");
        expect(f.events).not.toContain("prepare");
        expect(f.queries.some((q) => q.sql.includes("INSERT INTO"))).toBe(
          false,
        );
      } else {
        expect((await run).state).toBe("queued");
        expect(f.events.filter((v) => v === "prepare")).toHaveLength(1);
      }
      expect(f.events).toContain("competitor-inputs");
    },
  );

  it("snapshots current sorted targets and persists exact children under one preparation", async () => {
    const f = competitorFixture();
    const result = await f.run();
    expect(result).toMatchObject({
      type: "competitor_ads",
      state: "queued",
      deduplicated: false,
    });
    expect(f.input.repository.researchCompetitorInputs).toHaveBeenCalledTimes(
      1,
    );
    expect(f.events.indexOf("competitor-inputs")).toBeGreaterThan(
      f.events.indexOf("intelligence-lock"),
    );
    expect(f.events.indexOf("prepare")).toBeGreaterThan(
      f.events.indexOf("competitor-inputs"),
    );
    expect(f.events.filter((event) => event === "prepare")).toHaveLength(1);
    expect(f.events.filter((event) => event === "billing-commit")).toHaveLength(
      1,
    );
    const jobs = f.queries.filter((q) =>
      q.sql.includes("INSERT INTO intelligence_research_jobs"),
    );
    expect(jobs).toHaveLength(1);
    expect(jobs[0]?.params).toContain(
      JSON.stringify(
        f.options.competitors.map(({ id, version }) => ({ id, version })),
      ),
    );
    expect(jobs[0]?.params).not.toContain(
      f.options.competitors[0]?.meta_page_id,
    );
    const expected = competitorResearchPlan(
      f.options.competitors.map((row) => ({
        competitorId: row.id,
        targetVersion: row.version,
        metaPageId: row.meta_page_id,
        apiVersion: f.input.apiVersion,
        countries: f.input.countries,
      })),
      f.input.keyring.active,
    );
    const operation = f.queries.find((q) =>
      q.sql.includes("INSERT INTO intelligence_pilot_research_operations"),
    );
    expect(operation?.params).toContain(expected.planHash);
    expect(operation?.params).toContain(expected.semanticScopeHash);
    expect(operation?.params).toContain(2);
    const children = f.queries.filter((q) =>
      q.sql.includes("INSERT INTO intelligence_research_children"),
    );
    expect(children).toHaveLength(2);
    for (const [index, child] of expected.children.entries()) {
      expect(children[index]?.params).toContain(child.competitorId);
      expect(children[index]?.params).toContain(child.targetVersion);
      expect(children[index]?.params).toContain(child.requestDigest);
    }
    expect(JSON.stringify(f.receipts)).not.toContain("123456");
    expect(f.events.at(-1)).toBe("queued-audit");
  });

  it.each([1, 10])(
    "admits the exact %i-competitor boundary with one preparation",
    async (count) => {
      const f = competitorFixture();
      const ids = Array.from(
        { length: count },
        (_, index) =>
          `aaaaaaaa-bbbb-4ccc-8ddd-${(index + 1).toString(16).padStart(12, "0")}`,
      );
      f.input.command.competitorIds = [...ids].reverse();
      f.options.competitors = ids.map((id, index) => ({
        id,
        version: index + 1,
        meta_page_id: String(123456 + index),
      }));
      expect((await f.run()).type).toBe("competitor_ads");
      expect(f.events.filter((event) => event === "prepare")).toHaveLength(1);
      expect(
        f.events.filter((event) => event === "intelligence_research_children"),
      ).toHaveLength(count);
    },
  );

  it("rechecks a competitor replay after the ordered prefix without reading current targets", async () => {
    const f = competitorFixture();
    f.options.replays[1] = [f.binding];
    f.input.configRevision = "invalid";
    expect((await f.run()).deduplicated).toBe(true);
    expect(f.events).toContain("intelligence-lock");
    expect(f.events).not.toContain("competitor-inputs");
    expect(f.events).not.toContain("prepare");
  });

  it.each(["version", "countries", "configRevision"])(
    "refuses invalid provider %s before reservation",
    async (field) => {
      const f = competitorFixture();
      if (field === "version") f.input.apiVersion = "invalid";
      if (field === "countries") f.input.countries = [];
      if (field === "configRevision") f.input.configRevision = "invalid";
      await expect(f.run()).rejects.toThrow();
      expect(f.events).not.toContain("prepare");
      expect(f.queries.some((q) => q.sql.includes("INSERT INTO"))).toBe(false);
    },
  );

  it("replays a retained permutation before changed provider, config, mappings and grant checks", async () => {
    const f = competitorFixture();
    f.options.replays[0] = [f.binding];
    f.options.grantAvailable = false;
    f.input.config.metaReady = false;
    f.input.config.workerReady = false;
    f.input.config.privacyReady = false;
    f.input.configRevision = "invalid";
    f.input.apiVersion = "invalid";
    f.input.countries = [];
    f.options.competitors = [];
    f.input.command.competitorIds = [...competitorIds];
    expect(await f.run()).toEqual({
      id: job,
      type: "competitor_ads",
      state: "cancelled",
      deduplicated: true,
    });
    expect(f.events).not.toContain("billing-prefix");
    expect(f.events).not.toContain("competitor-inputs");
    expect(f.receipts).toHaveLength(0);
  });

  it.each(["metaReady", "workerReady", "privacyReady"] as const)(
    "holds new competitor work behind %s",
    async (field) => {
      const f = competitorFixture();
      f.input.config[field] = false;
      await expect(f.run()).rejects.toThrow("research_admission_unavailable");
      expect(f.events).not.toContain("prepare");
      expect(f.events).not.toContain("competitor-inputs");
    },
  );

  it.each(["owner", "member"] as const)(
    "rechecks actual %s for competitor admission",
    async (field) => {
      const f = competitorFixture();
      f.options[field] = false;
      await expect(f.run()).rejects.toThrow();
      expect(f.events).not.toContain("request-coverage");
    },
  );

  it("blocks unresolved sorted semantic scope before reading changed targets", async () => {
    const f = competitorFixture();
    f.options.semanticDuplicate = true;
    await expect(f.run()).rejects.toThrow("research_scope_unresolved");
    expect(f.events).not.toContain("competitor-inputs");
    expect(f.events).not.toContain("prepare");
  });

  it.each(["missing", "duplicate", "foreign", "mapping", "version"])(
    "refuses %s current target snapshots before reservation",
    async (kind) => {
      const f = competitorFixture();
      if (kind === "missing") f.options.competitors = [];
      if (kind === "duplicate")
        f.options.competitors = [
          f.options.competitors[0],
          f.options.competitors[0],
        ];
      if (kind === "foreign") f.options.competitors[0].id = job;
      if (kind === "mapping") f.options.competitors[0].meta_page_id = "invalid";
      if (kind === "version") f.options.competitors[0].version = 0;
      await expect(f.run()).rejects.toThrow();
      expect(f.events).not.toContain("prepare");
      expect(f.queries.some((q) => q.sql.includes("INSERT INTO"))).toBe(false);
    },
  );

  it.each([
    "competitor-inputs",
    "intelligence_research_children",
    "receipt",
    "billing-commit",
    "queued-audit",
  ])("propagates %s failure without subsequent work", async (failure) => {
    const f = competitorFixture();
    f.options.failAt = failure;
    await expect(f.run()).rejects.toThrow("controlled failure");
    expect(f.events.at(-1)).toBe(failure);
  });

  it.each([
    { type: "competitor_ads", competitorIds: [] },
    {
      type: "competitor_ads",
      competitorIds: Array.from(
        { length: 11 },
        (_, index) =>
          `aaaaaaaa-bbbb-4ccc-8ddd-${(index + 1).toString(16).padStart(12, "0")}`,
      ),
    },
    {
      type: "competitor_ads",
      competitorIds: [competitorIds[0], competitorIds[0]?.toUpperCase()],
    },
    { type: "competitor_ads", competitorIds, targetVersion: 7 },
    { type: "competitor_ads", competitorIds: ["invalid"] },
  ])(
    "rejects expanded or invalid competitor commands before database access",
    async (command) => {
      const f = competitorFixture();
      await expect(
        admitPilotCompetitorResearch({ ...f.input, command }),
      ).rejects.toThrow("invalid_research_command");
      expect(f.events).toHaveLength(0);
    },
  );

  it("keeps source commands outside the competitor entry point", async () => {
    const f = competitorFixture();
    await expect(
      admitPilotCompetitorResearch({
        ...f.input,
        command: { type: "customer_sources", query: "source query" },
      }),
    ).rejects.toThrow("invalid_research_command");
    expect(f.events).toHaveLength(0);
  });
});
