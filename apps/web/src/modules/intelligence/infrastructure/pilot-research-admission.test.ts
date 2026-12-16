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
import { researchRequestDigests } from "../application/pilot-research-plan";
import { admitPilotSourceResearch } from "./pilot-research-admission";

const workspace = "10000000-0000-4000-8000-000000000001",
  actorId = "10000000-0000-4000-8000-000000000002",
  job = "10000000-0000-4000-8000-000000000003",
  grant = "10000000-0000-4000-8000-000000000004";
const current = {
  workspaceId: workspace,
  actor: { userId: actorId, clerkUserId: "synthetic", sessionId: "synthetic" },
  role: "owner",
} as WorkspaceContext;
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
    status: {
      id: job,
      requested_by: actorId,
      type: command.type,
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
