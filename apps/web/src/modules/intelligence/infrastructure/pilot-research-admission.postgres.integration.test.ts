import { randomUUID } from "node:crypto";
import { sql } from "drizzle-orm";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { appendAudit } from "@/lib/audit";
import type { WorkspaceContext } from "@/lib/auth/workspace";
import type { AppTx } from "@/lib/db";
import { parseResearchKeyring } from "../application/pilot-research-keyring";
import { admitPilotSourceResearch } from "./pilot-research-admission";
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
  async function oneHold(workspace: string, job: string) {
    const result = await state(workspace);
    expect(result.counts).toMatchObject({
      jobs: 1,
      operations: 1,
      children: 1,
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
    type Result = Awaited<ReturnType<typeof admitPilotSourceResearch>>;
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
          const accepted = await runAdmission(tx, owner, key);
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
          return runAdmission(tx, owner, sameKey ? key : randomUUID());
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
});
