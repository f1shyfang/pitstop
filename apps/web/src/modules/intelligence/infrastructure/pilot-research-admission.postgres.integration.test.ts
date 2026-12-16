import { randomUUID } from "node:crypto";
import { sql } from "drizzle-orm";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { appendAudit } from "@/lib/audit";
import type { WorkspaceContext } from "@/lib/auth/workspace";
import type { AppTx } from "@/lib/db";
import { parseResearchKeyring } from "../application/pilot-research-keyring";
import { competitorResearchPlan } from "../application/pilot-research-plan";
import {
  admitPilotCompetitorResearch,
  admitPilotSourceResearch,
} from "./pilot-research-admission";
import {
  openResearchFixture,
  type ResearchFixture,
} from "./pilot-research-protocol.test-fixture";

// Importing this suite never connects. The shared fixture enforces exact local/CI
// identity, canonical migrations, an exclusive schema and finally cleanup.
const url = process.env.PILOT_RESEARCH_PROTOCOL_TEST_DATABASE_URL;
if (process.env.PILOT_RESEARCH_NATIVE_REQUIRED === "true" && !url)
  throw new Error("PILOT_RESEARCH_PROTOCOL_TEST_DATABASE_URL_required");
const native = url ? describe : describe.skip;
const oldSecret = Buffer.alloc(32, 17).toString("base64url");
const newSecret = Buffer.alloc(32, 23).toString("base64url");
const original = parseResearchKeyring(
  JSON.stringify({ active: oldSecret, retained: [] }),
);
const rotated = parseResearchKeyring(
  JSON.stringify({ active: newSecret, retained: [oldSecret] }),
);
const lost = parseResearchKeyring(
  JSON.stringify({ active: newSecret, retained: [] }),
);
const config = {
  metaReady: false,
  tavilyReady: true,
  analysisReady: false,
  workerReady: true,
  privacyReady: true,
  maxCompetitors: 10,
};
type Input = Parameters<typeof admitPilotSourceResearch>[0];

native("actual source research admission on canonical PostgreSQL", () => {
  let h: ResearchFixture;
  beforeAll(async () => {
    if (!url) throw new Error("explicit research database URL required");
    h = await openResearchFixture(url);
  }, 120000);
  afterAll(async () => {
    if (h) await h.close();
  });
  function admit(
    current: WorkspaceContext,
    requestKey = randomUUID(),
    changes: Partial<Input> = {},
  ) {
    return h.db.transaction((tx) =>
      runAdmission(tx, current, requestKey, changes),
    );
  }
  function runAdmission(
    tx: AppTx,
    current: WorkspaceContext,
    requestKey: string,
    changes: Partial<Input> = {},
  ) {
    return admitPilotSourceResearch({
      tx,
      current,
      keyring: original,
      ports: h.runtime,
      command: {
        type: "customer_sources",
        query: "Canonical admission source query",
      },
      requestKey,
      config,
      configRevision: "c".repeat(64),
      repository: h.repo,
      ...changes,
    });
  }
  async function state(workspace: string) {
    const counts = await h.client`SELECT
      (SELECT count(*)::int FROM intelligence_research_jobs WHERE workspace_id=${workspace}) AS jobs,
      (SELECT count(*)::int FROM intelligence_pilot_research_operations WHERE workspace_id=${workspace}) AS operations,
      (SELECT count(*)::int FROM intelligence_research_children WHERE workspace_id=${workspace}) AS children,
      (SELECT count(*)::int FROM intelligence_research_request_bindings WHERE workspace_id=${workspace}) AS bindings,
      (SELECT count(*)::int FROM intelligence_mutation_receipts WHERE workspace_id=${workspace}) AS receipts,
      (SELECT count(*)::int FROM billing_pilot_reservations WHERE workspace_id=${workspace}) AS reservations,
      (SELECT count(*)::int FROM identity_audit_events WHERE workspace_id=${workspace}) AS audits`;
    const usage =
      await h.client`SELECT meter,used::text,held::text,known_used_lower_bound::text,known_held_lower_bound::text FROM billing_pilot_usage WHERE workspace_id=${workspace} ORDER BY meter`;
    return { counts: counts[0], usage: [...usage] };
  }
  async function oneHold(workspace: string, job: string, children = 1) {
    const result = await state(workspace);
    expect(result.counts).toMatchObject({
      jobs: 1,
      operations: 1,
      children,
      bindings: 1,
      receipts: 1,
      reservations: 1,
    });
    const rows =
      await h.client`SELECT l.requested::text AS original,l.held::text,l.committed::text,l.released::text FROM billing_pilot_reservation_lines l JOIN intelligence_pilot_research_operations o ON o.reservation_id=l.reservation_id WHERE o.workspace_id=${workspace} AND o.job_id=${job}`;
    expect([...rows]).toEqual([
      { original: "1", held: "1", committed: "0", released: "0" },
    ]);
    expect(
      result.usage.find((r) => r.meter === "intelligence.research"),
    ).toMatchObject({ used: "0", held: "1" });
    const audits =
      await h.client`SELECT action FROM identity_audit_events WHERE workspace_id=${workspace} AND action IN ('billing.pilot.reservation_held','intelligence.research.queued') ORDER BY action`;
    expect([...audits]).toEqual([
      { action: "billing.pilot.reservation_held" },
      { action: "intelligence.research.queued" },
    ]);
  }
  it("commits the real prepared family, receipt, hold and two required audits", async () => {
    const f = await h.ownerFixture();
    const accepted = await admit(f.owner);
    expect(accepted).toMatchObject({ state: "queued", deduplicated: false });
    const [job] =
      await h.client`SELECT jsonb_typeof(input_refs) AS kind,input_refs FROM intelligence_research_jobs WHERE workspace_id=${f.workspaceId} AND id=${accepted.id}`;
    expect(job).toEqual({
      kind: "array",
      input_refs: [{ query: "Canonical admission source query" }],
    });
    await h.client`SELECT intelligence_research_assert_family(${f.workspaceId}::uuid,${accepted.id}::uuid)`;
    await oneHold(f.workspaceId, accepted.id);
  });
  it("reloads actual owner/membership and refuses a foreign tenant without writes", async () => {
    const a = await h.ownerFixture(),
      b = await h.ownerFixture();
    const before = await state(b.workspaceId);
    await expect(
      admit({ ...a.owner, workspaceId: b.owner.workspaceId, role: "owner" }),
    ).rejects.toMatchObject({
      code: "NOT_FOUND",
      message: "Resource not found",
    });
    expect(await state(b.workspaceId)).toEqual(before);
    await h.client`INSERT INTO identity_memberships(workspace_id,user_id) VALUES(${b.workspaceId},${a.actor.userId})`;
    await expect(
      admit({ ...a.owner, workspaceId: b.owner.workspaceId, role: "owner" }),
    ).rejects.toMatchObject({
      code: "FORBIDDEN",
      message: "Workspace owner access required.",
    });
    expect(await state(b.workspaceId)).toEqual(before);
  });
  it("replays the permanent old-key binding after receipt expiry, rotation, grant revocation and outage", async () => {
    const f = await h.ownerFixture(),
      key = randomUUID();
    const accepted = await admit(f.owner, key);
    await h.client`UPDATE intelligence_mutation_receipts SET expires_at='2000-01-01' WHERE workspace_id=${f.workspaceId}`;
    await h.client`UPDATE billing_pilot_grants SET state='revoked',revoked_at=now() WHERE workspace_id=${f.workspaceId}`;
    const before = await state(f.workspaceId);
    const replay = await admit(f.owner, key, {
      keyring: rotated,
      configRevision: "invalid",
      config: {
        ...config,
        tavilyReady: false,
        workerReady: false,
        privacyReady: false,
      },
    });
    expect(replay).toEqual({ ...accepted, deduplicated: true });
    expect(await state(f.workspaceId)).toEqual(before);
  });
  it("rejects missing retained coverage, changed command and scrubbed permanent binding", async () => {
    const f = await h.ownerFixture(),
      key = randomUUID();
    await admit(f.owner, key);
    const before = await state(f.workspaceId);
    await expect(admit(f.owner, key, { keyring: lost })).rejects.toThrow(
      "research_retained_request_key_missing",
    );
    await expect(
      admit(f.owner, key, {
        command: {
          type: "customer_sources",
          query: "A different source command",
        },
      }),
    ).rejects.toThrow("idempotency_key_reused");
    expect(await state(f.workspaceId)).toEqual(before);
    await h.client`UPDATE intelligence_research_request_bindings SET state='scrubbed',command_digest=NULL WHERE workspace_id=${f.workspaceId}`;
    await expect(admit(f.owner, key)).rejects.toThrow(
      "idempotency_receipt_redacted",
    );
    expect(await state(f.workspaceId)).toEqual(before);
  });
  it("unresolved semantic scope blocks new keys across rotation, config and generation", async () => {
    const f = await h.ownerFixture();
    const accepted = await admit(f.owner);
    await h.client`UPDATE intelligence_workspace_state SET generation=generation+1 WHERE workspace_id=${f.workspaceId}`;
    const before = await state(f.workspaceId);
    await expect(
      admit(f.owner, randomUUID(), {
        keyring: rotated,
        configRevision: "d".repeat(64),
      }),
    ).rejects.toThrow("research_scope_unresolved");
    expect(await state(f.workspaceId)).toEqual(before);
    await oneHold(f.workspaceId, accepted.id);
  });
  async function overlappingAdmissions(
    owner: WorkspaceContext,
    sameKey: boolean,
    run: (
      tx: AppTx,
      owner: WorkspaceContext,
      key: string,
    ) => Promise<
      | Awaited<ReturnType<typeof admitPilotSourceResearch>>
      | Awaited<ReturnType<typeof admitPilotCompetitorResearch>>
    > = runAdmission,
  ) {
    const key = randomUUID();
    let release = () => {},
      announce = () => {};
    const gate = new Promise<void>((resolve) => {
      release = resolve;
    });
    const entered = new Promise<void>((resolve) => {
      announce = resolve;
    });
    let firstPid = 0,
      secondPid = 0;
    let timer: ReturnType<typeof setTimeout> | undefined;
    type Result =
      | Awaited<ReturnType<typeof admitPilotSourceResearch>>
      | Awaited<ReturnType<typeof admitPilotCompetitorResearch>>;
    type Outcome = { ok: true; value: Result } | { ok: false; error: unknown };
    const pending: Promise<Outcome>[] = [];
    const observe = (promise: Promise<Result>): Promise<Outcome> =>
      promise.then(
        (value) => ({ ok: true as const, value }),
        (error) => ({ ok: false as const, error }),
      );
    try {
      const first = observe(
        h.db.transaction(async (tx) => {
          firstPid = Number(
            (await tx.execute(sql`SELECT pg_backend_pid() AS pid`))[0].pid,
          );
          const accepted = await run(tx, owner, key);
          // Coordinator has acquired the real prefix and written its full family,
          // but the real outer transaction has not committed or released locks.
          announce();
          await gate;
          return accepted;
        }),
      );
      pending.push(first);
      await Promise.race([
        entered,
        first.then(() => {
          throw new Error("first admission exited before gate");
        }),
        new Promise<never>((_, reject) => {
          timer = setTimeout(
            () => reject(new Error("admission gate timeout")),
            5000,
          );
        }),
      ]);
      const second = observe(
        h.db.transaction(async (tx) => {
          secondPid = Number(
            (await tx.execute(sql`SELECT pg_backend_pid() AS pid`))[0].pid,
          );
          return run(tx, owner, sameKey ? key : randomUUID());
        }),
      );
      pending.push(second);
      let blocked = false;
      const deadline = Date.now() + 2000;
      while (Date.now() < deadline) {
        if (secondPid) {
          const [row] =
            await h.client`SELECT pg_blocking_pids(${secondPid}) AS blockers`;
          if (row.blockers.includes(firstPid)) {
            blocked = true;
            break;
          }
        }
        await new Promise((resolve) => setTimeout(resolve, 20));
      }
      expect(firstPid).toBeGreaterThan(0);
      expect(secondPid).not.toBe(firstPid);
      expect(blocked).toBe(true);
      release();
      return await Promise.all([first, second]);
    } finally {
      if (timer) clearTimeout(timer);
      release();
      // Every transaction is immediately rejection-observed and drained even
      // when lock observation fails; fixture statement/lock deadlines remain active.
      await Promise.allSettled(pending);
    }
  }
  it("concurrent same-key calls demonstrably wait then commit one family and hold", async () => {
    const f = await h.ownerFixture();
    const [first, second] = await overlappingAdmissions(f.owner, true);
    expect(first.ok).toBe(true);
    expect(second.ok).toBe(true);
    if (!first.ok || !second.ok)
      throw new Error("expected both admissions to resolve");
    expect(second.value).toEqual({ ...first.value, deduplicated: true });
    expect(first.value.deduplicated).toBe(false);
    await oneHold(f.workspaceId, first.value.id);
  }, 30000);
  it("concurrent distinct keys demonstrably wait then reject duplicate semantic scope", async () => {
    const f = await h.ownerFixture();
    const [first, second] = await overlappingAdmissions(f.owner, false);
    expect(first.ok).toBe(true);
    expect(second.ok).toBe(false);
    if (!first.ok || second.ok)
      throw new Error("expected one accepted admission and one conflict");
    expect(second.error).toMatchObject({
      code: "conflict",
      message: "research_scope_unresolved",
    });
    await oneHold(f.workspaceId, first.value.id);
  }, 30000);
  it.each(["receipt", "queued-audit"] as const)(
    "real transaction rolls back all family/accounting writes after %s failure",
    async (failure) => {
      const f = await h.ownerFixture(),
        before = await state(f.workspaceId);
      const repository = {
        lockWorkspace: h.repo.lockWorkspace.bind(h.repo),
        requireContentAvailable: h.repo.requireContentAvailable.bind(h.repo),
        currentGeneration: h.repo.currentGeneration.bind(h.repo),
        saveReceipt: async (...args: Parameters<typeof h.repo.saveReceipt>) => {
          await h.repo.saveReceipt(...args);
          if (failure === "receipt")
            throw new Error("controlled receipt failure");
        },
      };
      const audit: typeof appendAudit = async (...args) => {
        const result = await appendAudit(...args);
        if (failure === "queued-audit")
          throw new Error("controlled queued-audit failure");
        return result;
      };
      await expect(
        admit(f.owner, randomUUID(), { repository, audit }),
      ).rejects.toThrow(`controlled ${failure} failure`);
      expect(await state(f.workspaceId)).toEqual(before);
    },
  );

  type CompetitorInput = Parameters<typeof admitPilotCompetitorResearch>[0];
  async function competitorFixture(count = 2) {
    const owner = await h.ownerFixture();
    const ids = Array.from({ length: count }, () => randomUUID()).sort();
    for (const [index, id] of ids.entries())
      await h.client`INSERT INTO intelligence_competitors(workspace_id,id,name,meta_page_id) VALUES(${owner.workspaceId},${id},'Admission competitor',${String(123456 + index)})`;
    return { ...owner, ids };
  }
  function admitCompetitors(
    current: WorkspaceContext,
    ids: string[],
    requestKey = randomUUID(),
    changes: Partial<CompetitorInput> = {},
  ) {
    return h.db.transaction((tx) =>
      runCompetitors(tx, current, ids, requestKey, changes),
    );
  }
  function runCompetitors(
    tx: AppTx,
    current: WorkspaceContext,
    ids: string[],
    requestKey: string,
    changes: Partial<CompetitorInput> = {},
  ) {
    return admitPilotCompetitorResearch({
      tx,
      current,
      keyring: original,
      ports: h.runtime,
      command: { type: "competitor_ads", competitorIds: ids },
      requestKey,
      config: { ...config, metaReady: true, tavilyReady: false },
      configRevision: "c".repeat(64),
      apiVersion: "v23.0",
      countries: ["AU", "US"],
      repository: h.repo,
      ...changes,
    });
  }

  it.each([1, 10])(
    "admits %i exact competitors in sorted order under one real lifetime hold",
    async (count) => {
      const f = await competitorFixture(count);
      const accepted = await admitCompetitors(
        f.owner,
        [...f.ids].reverse().map((id) => id.toUpperCase()),
      );
      expect(accepted).toMatchObject({
        type: "competitor_ads",
        state: "queued",
        deduplicated: false,
      });
      const [job] =
        await h.client`SELECT input_refs,provider,accounting_protocol FROM intelligence_research_jobs WHERE workspace_id=${f.workspaceId} AND id=${accepted.id}`;
      expect(job).toEqual({
        input_refs: f.ids.map((id) => ({ id, version: 1 })),
        provider: "meta_ad_library",
        accounting_protocol: "pilot_research_v1",
      });
      const expected = competitorResearchPlan(
        f.ids.map((competitorId, index) => ({
          competitorId,
          targetVersion: 1,
          metaPageId: String(123456 + index),
          apiVersion: "v23.0",
          countries: ["AU", "US"],
        })),
        original.active,
      );
      const [operation] =
        await h.client`SELECT planned_count,plan_hash,semantic_scope_hash FROM intelligence_pilot_research_operations WHERE workspace_id=${f.workspaceId} AND job_id=${accepted.id}`;
      expect(operation).toEqual({
        planned_count: count,
        plan_hash: expected.planHash,
        semantic_scope_hash: expected.semanticScopeHash,
      });
      const children =
        await h.client`SELECT child_ordinal,competitor_id,target_version,request_digest,digest_key_id,query_digest FROM intelligence_research_children WHERE workspace_id=${f.workspaceId} AND job_id=${accepted.id} ORDER BY child_ordinal`;
      expect([...children]).toEqual(
        expected.children.map((child) => ({
          child_ordinal: child.ordinal,
          competitor_id: child.competitorId,
          target_version: child.targetVersion,
          request_digest: child.requestDigest,
          digest_key_id: child.digestKeyId,
          query_digest: null,
        })),
      );
      await h.client`SELECT intelligence_research_assert_family(${f.workspaceId}::uuid,${accepted.id}::uuid)`;
      await oneHold(f.workspaceId, accepted.id, count);
      const [dispatch] =
        await h.client`SELECT count(*)::int AS count FROM intelligence_research_authorizations WHERE workspace_id=${f.workspaceId}`;
      expect(dispatch.count).toBe(0);
    },
  );

  it("replays a competitor set after rotation, changed or archived mappings, grant revocation and provider outage", async () => {
    const f = await competitorFixture();
    const key = randomUUID();
    const accepted = await admitCompetitors(f.owner, f.ids, key);
    await h.client`UPDATE intelligence_mutation_receipts SET expires_at='2000-01-01' WHERE workspace_id=${f.workspaceId}`;
    await h.client`UPDATE intelligence_competitors SET version=version+1,meta_page_id=NULL,archived_at=now() WHERE workspace_id=${f.workspaceId}`;
    await h.client`UPDATE billing_pilot_grants SET state='revoked',revoked_at=now() WHERE workspace_id=${f.workspaceId}`;
    const before = await state(f.workspaceId);
    const replay = await admitCompetitors(f.owner, [...f.ids].reverse(), key, {
      keyring: rotated,
      configRevision: "invalid",
      apiVersion: "invalid",
      countries: [],
      config: {
        ...config,
        metaReady: false,
        workerReady: false,
        privacyReady: false,
      },
    });
    expect(replay).toEqual({ ...accepted, deduplicated: true });
    expect(await state(f.workspaceId)).toEqual(before);
  });

  it("keeps unresolved competitor scope across permutations, current versions, key and config changes", async () => {
    const f = await competitorFixture();
    const accepted = await admitCompetitors(f.owner, f.ids);
    await h.client`UPDATE intelligence_competitors SET version=version+1,meta_page_id='654321' WHERE workspace_id=${f.workspaceId}`;
    await h.client`UPDATE intelligence_workspace_state SET generation=generation+1 WHERE workspace_id=${f.workspaceId}`;
    const before = await state(f.workspaceId);
    await expect(
      admitCompetitors(f.owner, [...f.ids].reverse(), randomUUID(), {
        keyring: rotated,
        configRevision: "d".repeat(64),
        apiVersion: "v24.0",
      }),
    ).rejects.toThrow("research_scope_unresolved");
    expect(await state(f.workspaceId)).toEqual(before);
    await oneHold(f.workspaceId, accepted.id, 2);
  });

  it.each(["missing", "foreign", "archived", "mapping"])(
    "refuses %s competitors with no family or accounting writes",
    async (kind) => {
      const f = await competitorFixture();
      const ids = [...f.ids];
      if (kind === "missing") ids[0] = randomUUID();
      if (kind === "foreign") {
        const other = await competitorFixture(1);
        ids[0] = other.ids[0];
      }
      if (kind === "archived")
        await h.client`UPDATE intelligence_competitors SET archived_at=now(),version=version+1 WHERE workspace_id=${f.workspaceId} AND id=${ids[0]}`;
      if (kind === "mapping")
        await h.client`UPDATE intelligence_competitors SET meta_page_id=NULL,version=version+1 WHERE workspace_id=${f.workspaceId} AND id=${ids[0]}`;
      const before = await state(f.workspaceId);
      await expect(admitCompetitors(f.owner, ids)).rejects.toThrow();
      expect(await state(f.workspaceId)).toEqual(before);
    },
  );

  it("uses current actor and tenant membership for competitor admission and permanent replay", async () => {
    const a = await competitorFixture(),
      b = await h.ownerFixture();
    const key = randomUUID();
    await admitCompetitors(a.owner, a.ids, key);
    const before = await state(a.workspaceId);
    await expect(
      admitCompetitors(
        { ...b.owner, workspaceId: a.owner.workspaceId, role: "owner" },
        a.ids,
        key,
      ),
    ).rejects.toMatchObject({ code: "NOT_FOUND" });
    await h.client`INSERT INTO identity_memberships(workspace_id,user_id) VALUES(${a.workspaceId},${b.actor.userId})`;
    await expect(
      admitCompetitors(
        { ...b.owner, workspaceId: a.owner.workspaceId, role: "owner" },
        a.ids,
        key,
      ),
    ).rejects.toMatchObject({ code: "FORBIDDEN" });
    expect(await state(a.workspaceId)).toEqual(before);
  });

  it("refuses changed competitor commands and missing retained request coverage", async () => {
    const f = await competitorFixture();
    const key = randomUUID();
    await admitCompetitors(f.owner, f.ids, key);
    const before = await state(f.workspaceId);
    await expect(
      admitCompetitors(f.owner, f.ids.slice(0, 1), key),
    ).rejects.toThrow("idempotency_key_reused");
    await expect(
      admitCompetitors(f.owner, f.ids, key, { keyring: lost }),
    ).rejects.toThrow("research_retained_request_key_missing");
    expect(await state(f.workspaceId)).toEqual(before);
  });

  it.each(["receipt", "queued-audit"] as const)(
    "rolls back the complete multi-competitor family after real %s failure",
    async (failure) => {
      const f = await competitorFixture();
      const before = await state(f.workspaceId);
      const repository: CompetitorInput["repository"] = {
        lockWorkspace: h.repo.lockWorkspace.bind(h.repo),
        requireContentAvailable: h.repo.requireContentAvailable.bind(h.repo),
        currentGeneration: h.repo.currentGeneration.bind(h.repo),
        researchCompetitorInputs: h.repo.researchCompetitorInputs.bind(h.repo),
        saveReceipt: async (...args) => {
          await h.repo.saveReceipt(...args);
          if (failure === "receipt")
            throw new Error("controlled receipt failure");
        },
      };
      const audit: typeof appendAudit = async (...args) => {
        const result = await appendAudit(...args);
        if (failure === "queued-audit")
          throw new Error("controlled queued-audit failure");
        return result;
      };
      await expect(
        admitCompetitors(f.owner, f.ids, randomUUID(), { repository, audit }),
      ).rejects.toThrow(`controlled ${failure} failure`);
      expect(await state(f.workspaceId)).toEqual(before);
    },
  );

  it.each([true, false])(
    "serializes concurrent multi-competitor admissions with same key %s",
    async (sameKey) => {
      const f = await competitorFixture();
      const [first, second] = await overlappingAdmissions(
        f.owner,
        sameKey,
        (tx, owner, key) =>
          runCompetitors(tx, owner, [...f.ids].reverse(), key),
      );
      expect(first.ok).toBe(true);
      if (!first.ok) throw new Error("first competitor admission failed");
      if (sameKey) {
        expect(second.ok).toBe(true);
        if (!second.ok) throw new Error("competitor replay failed");
        expect(second.value).toEqual({ ...first.value, deduplicated: true });
      } else {
        expect(second.ok).toBe(false);
        if (second.ok) throw new Error("duplicate semantic scope admitted");
        expect(second.error).toMatchObject({
          message: "research_scope_unresolved",
        });
      }
      await oneHold(f.workspaceId, first.value.id, 2);
    },
    30000,
  );
});
