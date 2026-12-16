import { createHash, randomUUID } from "node:crypto";
import { readFile, writeFile } from "node:fs/promises";
import { type SQL, sql } from "drizzle-orm";
import { PgDialect } from "drizzle-orm/pg-core";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type { AppDb, AppTx } from "@/lib/db";
import { parseErasureKeyring } from "../application/erasure";
import { createIntelligenceErasurePort } from "./erasure-repository";
import {
  bareErasureOwner,
  capturedSource,
  erasureDigestSecret,
  erasureSnapshot,
  originalFinancialProof,
  sourceOperation,
} from "./erasure-suppression.test-fixture";
import { withManualAuthoring } from "./manual-authoring.test-fixture";
import {
  openResearchFixture,
  type ResearchFixture,
} from "./pilot-research-protocol.test-fixture";
import {
  authorized,
  configureDefaultDeliveryWorkflow,
  executor,
} from "./planning-default-delivery.test-fixture";

const bound = vi.hoisted(() => ({
  db: undefined as AppDb | undefined,
  clerkUserId: "",
}));
vi.mock("server-only", () => ({}));
vi.mock("@clerk/nextjs/server", () => ({
  auth: async () => ({
    userId: bound.clerkUserId,
    sessionId: "owned-erasure-native",
  }),
}));
vi.mock("@/lib/db", async (original) => ({
  ...(await original<Record<string, unknown>>()),
  getDb() {
    if (!bound.db) throw Error("missing owned erasure database");
    return bound.db;
  },
}));
const url = process.env.PILOT_RESEARCH_PROTOCOL_TEST_DATABASE_URL;
if (process.env.PILOT_RESEARCH_NATIVE_REQUIRED === "true" && !url)
  throw Error("explicit erasure native database URL required");
const native = url ? describe : describe.skip;
const source = {
  id: "controlled-same-provider-source",
  url: "https://example.test/known-erased-source",
  title: "Owned synthetic source",
  content: "Synthetic private provider observation",
};
native("keyed erasure and original source suppression", () => {
  let h: ResearchFixture;
  let providerCalls = 0;
  beforeEach(async () => {
    if (!url) throw Error("explicit URL");
    h = await openResearchFixture(url);
    bound.db = h.db;
    await configureDefaultDeliveryWorkflow();
    vi.stubEnv("INTELLIGENCE_IDEMPOTENCY_HMAC_KEY", erasureDigestSecret);
    vi.stubEnv(
      "INTELLIGENCE_ERASURE_HMAC_KEYRING",
      JSON.stringify({
        active: Buffer.alloc(32, 31).toString("base64url"),
        retained: [],
      }),
    );
    providerCalls = 0;
    vi.stubGlobal(
      "fetch",
      vi.fn(async () => {
        providerCalls++;
        throw Error("Unexpected external provider HTTP");
      }),
    );
  }, 120000);
  afterEach(async () => {
    bound.db = undefined;
    if (h) await h.close();
    vi.unstubAllGlobals();
  }, 30000);
  async function redact(
    f: {
      actor: { clerkUserId: string };
      workspaceId: string;
      evidenceId: string;
      evidenceVersion: number;
    },
    expectedVersion = f.evidenceVersion,
    key = randomUUID(),
  ) {
    bound.clerkUserId = f.actor.clerkUserId;
    const { DELETE } = await import(
      "@/app/api/intelligence/workspaces/[workspaceId]/evidence/[evidenceId]/route"
    );
    const response = await DELETE(
      new Request(
        `http://127.0.0.1:1/api/intelligence/workspaces/${f.workspaceId}/evidence/${f.evidenceId}`,
        {
          method: "DELETE",
          headers: {
            "Content-Type": "application/json",
            Origin: "http://127.0.0.1:1",
            "sec-fetch-site": "same-origin",
            "Idempotency-Key": key,
          },
          body: JSON.stringify({ expectedVersion }),
        },
      ),
      {
        params: Promise.resolve({
          workspaceId: f.workspaceId,
          evidenceId: f.evidenceId,
        }),
      },
    );
    return { status: response.status, body: await response.json() };
  }
  it("rejects genuinely stale redaction version before erasing an updated original source", async () => {
    const owner = await h.ownerFixture();
    const created = await authorized(h, owner.owner, (tx) =>
      h.repo.createManualEvidence(executor(tx), owner.workspaceId, {
        excerpt: "Actual original manual source",
      }),
    );
    const f = { ...owner, evidenceId: String(created.id), evidenceVersion: 1 };
    await authorized(h, f.owner, (tx) =>
      h.repo.correctManualEvidence(
        executor(tx),
        f.workspaceId,
        f.evidenceId,
        f.evidenceVersion,
        { excerpt: "Actual owner correction after original version" },
      ),
    );
    const before =
      await h.client`SELECT to_jsonb(e) AS head,to_jsonb(r) AS revision FROM intelligence_evidence e JOIN intelligence_evidence_revisions r ON r.workspace_id=e.workspace_id AND r.evidence_id=e.id AND r.revision=e.current_revision WHERE e.workspace_id=${f.workspaceId} AND e.id=${f.evidenceId}`;
    expect((await redact(f, f.evidenceVersion)).status).toBe(409);
    expect(
      await h.client`SELECT to_jsonb(e) AS head,to_jsonb(r) AS revision FROM intelligence_evidence e JOIN intelligence_evidence_revisions r ON r.workspace_id=e.workspace_id AND r.evidence_id=e.id AND r.revision=e.current_revision WHERE e.workspace_id=${f.workspaceId} AND e.id=${f.evidenceId}`,
    ).toEqual(before);
    expect(providerCalls).toBe(0);
  }, 60000);
  it("same committed redaction immediately erases the actual associated provider query without rewriting captured proof", async () => {
    const f = await capturedSource(h, source),
      proof = await originalFinancialProof(h, f.jobId);
    expect((await redact(f)).status).toBe(200);
    const [head] =
      await h.client`SELECT redacted_at,provider,external_id,identity_digest FROM intelligence_evidence WHERE workspace_id=${f.workspaceId} AND id=${f.evidenceId}`;
    expect(head.redacted_at).not.toBeNull();
    expect(head).toMatchObject({
      provider: null,
      external_id: null,
      identity_digest: null,
    });
    const [job] =
      await h.client`SELECT input_refs FROM intelligence_research_jobs WHERE workspace_id=${f.workspaceId} AND id=${f.jobId}`;
    expect(job.input_refs).toEqual([]);
    expect(await originalFinancialProof(h, f.jobId)).toEqual(proof);
    expect(providerCalls).toBe(0);
  }, 60000);
  it("fresh current-generation new-key research cannot reingest the same actual erased provider identity", async () => {
    const f = await capturedSource(h, source),
      proof = await originalFinancialProof(h, f.jobId);
    expect((await redact(f)).status).toBe(200);
    const next = await sourceOperation(h, source, f);
    await next.run();
    expect(next.calls()).toBe(1);
    const [current] =
      await h.client`SELECT count(*)::int AS n FROM intelligence_evidence WHERE workspace_id=${f.workspaceId} AND origin='provider' AND redacted_at IS NULL`;
    expect(current.n).toBe(0);
    expect(await originalFinancialProof(h, f.jobId)).toEqual(proof);
    expect(providerCalls).toBe(0);
  }, 60000);
  it("existing old-generation late response remains denied while original financial proof is retained", async () => {
    const f = await capturedSource(h, source),
      proof = await originalFinancialProof(h, f.jobId);
    let release = () => {},
      started = () => {};
    const gate = new Promise<void>((r) => {
        release = r;
      }),
      ready = new Promise<void>((r) => {
        started = r;
      });
    const late = await sourceOperation(h, source, f, async () => {
      started();
      await gate;
    });
    const running = late.run().then(
      (value) => ({ ok: true as const, value }),
      (error) => ({ ok: false as const, error }),
    );
    let failure: unknown, timer: ReturnType<typeof setTimeout> | undefined;
    try {
      await Promise.race([
        ready,
        new Promise<never>((_, reject) => {
          timer = setTimeout(
            () => reject(Error("Actual provider transport was not reached")),
            2500,
          );
        }),
      ]);
      if (timer) clearTimeout(timer);
      expect((await redact(f)).status).toBe(200);
    } catch (error) {
      failure = error;
    } finally {
      if (timer) clearTimeout(timer);
      release();
    }
    const result = await running;
    if (failure) throw failure;
    if (!result.ok) throw result.error;
    expect(result.value.state).toBe("unknown");
    const [rows] =
      await h.client`SELECT (SELECT count(*)::int FROM intelligence_evidence WHERE workspace_id=${f.workspaceId} AND redacted_at IS NULL) AS current,(SELECT count(*)::int FROM intelligence_research_deliveries WHERE workspace_id=${late.workspaceId} AND job_id=${late.jobId}) AS deliveries`;
    expect(rows).toEqual({ current: 0, deliveries: 0 });
    expect(await originalFinancialProof(h, f.jobId)).toEqual(proof);
    expect(late.calls()).toBe(1);
    expect(providerCalls).toBe(0);
  }, 60000);

  const keyA = Buffer.alloc(32, 31).toString("base64url"),
    keyB = Buffer.alloc(32, 32).toString("base64url");
  function keys(active: string = keyA, retained: string[] = []) {
    vi.stubEnv(
      "INTELLIGENCE_ERASURE_HMAC_KEYRING",
      JSON.stringify({ active, retained }),
    );
  }
  async function manual(
    f: { actor: { clerkUserId: string }; workspaceId: string },
    excerpt: string,
    referenceUrl?: string,
    key = randomUUID(),
  ) {
    bound.clerkUserId = f.actor.clerkUserId;
    const { POST } = await import(
      "@/app/api/intelligence/workspaces/[workspaceId]/evidence/route"
    );
    const response = await withManualAuthoring(() =>
      POST(
        new Request(
          `http://127.0.0.1:1/api/intelligence/workspaces/${f.workspaceId}/evidence`,
          {
            method: "POST",
            headers: {
              "Content-Type": "application/json",
              Origin: "http://127.0.0.1:1",
              "sec-fetch-site": "same-origin",
              "Idempotency-Key": key,
            },
            body: JSON.stringify({
              excerpt,
              ...(referenceUrl ? { referenceUrl } : {}),
            }),
          },
        ),
        { params: Promise.resolve({ workspaceId: f.workspaceId }) },
      ),
    );
    return { status: response.status, body: await response.json() };
  }
  async function suppressed(op: Awaited<ReturnType<typeof sourceOperation>>) {
    expect(await op.run()).toEqual({
      state: "settled",
      jobId: op.jobId,
      decision: "release",
    });
    expect(op.calls()).toBe(1);
    const [facts] =
      await h.client`SELECT f.terminal_kind,f.dispatch_id,b.returned_count,b.inserted_count,(SELECT count(*)::int FROM intelligence_research_deliveries d WHERE d.workspace_id=f.workspace_id AND d.job_id=f.job_id) AS delivered FROM intelligence_research_finalities f JOIN intelligence_research_batches b ON b.workspace_id=f.workspace_id AND b.job_id=f.job_id WHERE f.workspace_id=${op.workspaceId} AND f.job_id=${op.jobId}`;
    expect(facts).toMatchObject({
      terminal_kind: "result",
      returned_count: 1,
      inserted_count: 0,
      delivered: 0,
    });
    expect(facts.dispatch_id).not.toBeNull();
  }
  it("known stable identity, URL and exact content survive new keys, receipt expiry and provider-version changes", async () => {
    const f = await capturedSource(h, source),
      proof = await originalFinancialProof(h, f.jobId);
    expect((await redact(f)).status).toBe(200);
    await h.client`UPDATE intelligence_mutation_receipts SET expires_at=CURRENT_TIMESTAMP-interval '1 second' WHERE workspace_id=${f.workspaceId}`;
    await suppressed(
      await sourceOperation(
        h,
        {
          ...source,
          url: "https://example.test/new-identity-url",
          content: "Changed source text under the same vendor identity",
        },
        f,
      ),
    );
    await suppressed(
      await sourceOperation(
        h,
        {
          ...source,
          id: "new-vendor-id",
          content: "Changed source text with same known URL",
        },
        f,
      ),
    );
    await suppressed(
      await sourceOperation(
        h,
        {
          ...source,
          id: "another-vendor-id",
          url: "https://example.test/another-known-content-location",
        },
        f,
      ),
    );
    expect((await manual(f, source.content)).status).toBe(409);
    expect(
      (await manual(f, "Novel text at the known source URL", source.url))
        .status,
    ).toBe(409);
    const blocked = await h.db.transaction((tx) =>
      createIntelligenceErasurePort().suppressedContentIndices(
        executor(tx),
        f.workspaceId,
        [
          {
            provider: "tavily",
            providerVersion: "next-search-protocol",
            externalId: source.id,
            excerpt: "Different version text",
            referenceUrl: "https://example.test/version-location",
            payload: null,
          },
        ],
      ),
    );
    expect([...blocked]).toEqual([0]);
    const other = await capturedSource(h, source);
    expect(other.workspaceId).not.toBe(f.workspaceId);
    expect(
      (
        await manual(
          f,
          `Genuinely novel explicit owner content ${randomUUID()}`,
        )
      ).status,
    ).toBe(201);
    expect(await originalFinancialProof(h, f.jobId)).toEqual(proof);
    expect(providerCalls).toBe(0);
  }, 60000);
  it("all actual provider revisions are fingerprinted before wipe, including historical URLs and text", async () => {
    const f = await capturedSource(h, source),
      changed = {
        ...source,
        url: "https://example.test/new-revision-location",
        content: "Actual changed provider revision text",
      };
    const revision = await sourceOperation(h, changed, f);
    expect(await revision.run()).toEqual({
      state: "settled",
      jobId: revision.jobId,
      decision: "capture",
    });
    const [head] =
      await h.client`SELECT version,current_revision FROM intelligence_evidence WHERE workspace_id=${f.workspaceId} AND id=${f.evidenceId}`;
    expect(head.current_revision).toBe(2);
    expect(
      (await redact({ ...f, evidenceVersion: Number(head.version) })).status,
    ).toBe(200);
    const rows =
      await h.client`SELECT excerpt,payload,reference_url,external_id,dedupe_digest FROM intelligence_evidence_revisions WHERE workspace_id=${f.workspaceId} AND evidence_id=${f.evidenceId} ORDER BY revision`;
    expect(rows).toHaveLength(2);
    for (const row of rows)
      expect(row).toEqual({
        excerpt: null,
        payload: null,
        reference_url: null,
        external_id: null,
        dedupe_digest: null,
      });
    expect((await manual(f, source.content)).status).toBe(409);
    expect((await manual(f, changed.content)).status).toBe(409);
    expect(
      (await manual(f, "Novel excerpt on older known URL", source.url)).status,
    ).toBe(409);
    expect(
      (await manual(f, "Novel excerpt on newer known URL", changed.url)).status,
    ).toBe(409);
    expect(providerCalls).toBe(0);
  }, 60000);
  it("retained-key rotation blocks known sources; missing old keys block new content while valid active key still permits further erasure", async () => {
    const f = await capturedSource(h, source);
    const extra = await manual(f, `Still-present source ${randomUUID()}`);
    expect(extra.status).toBe(201);
    expect((await redact(f)).status).toBe(200);
    keys(keyB, [keyA]);
    await suppressed(await sourceOperation(h, source, f));
    keys(keyB);
    const before = await originalFinancialProof(h, f.jobId),
      count = Number(
        (
          await h.client`SELECT count(*)::int AS n FROM intelligence_research_jobs WHERE workspace_id=${f.workspaceId}`
        )[0].n,
      );
    expect(
      (await manual(f, "Novel content while a required old key is absent"))
        .status,
    ).toBe(503);
    await expect(
      sourceOperation(
        h,
        {
          ...source,
          id: "novel",
          url: "https://example.test/novel",
          content: "Novel provider content",
        },
        f,
      ),
    ).rejects.toMatchObject({
      code: "unavailable",
      reason: "erasure_required_key_unavailable",
    });
    expect(
      Number(
        (
          await h.client`SELECT count(*)::int AS n FROM intelligence_research_jobs WHERE workspace_id=${f.workspaceId}`
        )[0].n,
      ),
    ).toBe(count);
    const further = {
      ...f,
      evidenceId: String(extra.body.data.id),
      evidenceVersion: Number(extra.body.data.version),
    };
    expect((await redact(further)).status).toBe(200);
    const [coverage] =
      await h.client`SELECT key_id FROM intelligence_evidence_erasures WHERE workspace_id=${f.workspaceId} AND evidence_id=${further.evidenceId}`;
    expect(coverage.key_id).toBe(
      parseErasureKeyring(JSON.stringify({ active: keyB, retained: [] })).active
        .id,
    );
    keys(keyB, [keyA]);
    expect(
      (await manual(f, `New allowed explicit content ${randomUUID()}`)).status,
    ).toBe(201);
    expect((await manual(f, source.content)).status).toBe(409);
    expect(await originalFinancialProof(h, f.jobId)).toEqual(before);
    expect(providerCalls).toBe(0);
  }, 60000);
  it("missing active configuration cannot certify redaction or append new content", async () => {
    const f = await capturedSource(h, source),
      before = await originalFinancialProof(h, f.jobId),
      [head] =
        await h.client`SELECT to_jsonb(e) AS row FROM intelligence_evidence e WHERE workspace_id=${f.workspaceId} AND id=${f.evidenceId}`;
    vi.stubEnv("INTELLIGENCE_ERASURE_HMAC_KEYRING", "");
    expect((await redact(f)).status).toBe(503);
    expect(
      (await manual(f, "Novel explicit content without active key")).status,
    ).toBe(503);
    expect(
      (
        await h.client`SELECT to_jsonb(e) AS row FROM intelligence_evidence e WHERE workspace_id=${f.workspaceId} AND id=${f.evidenceId}`
      )[0],
    ).toEqual(head);
    expect(
      await h.client`SELECT * FROM intelligence_evidence_erasures WHERE workspace_id=${f.workspaceId}`,
    ).toHaveLength(0);
    expect(
      await h.client`SELECT * FROM intelligence_erasure_tombstones WHERE workspace_id=${f.workspaceId}`,
    ).toHaveLength(0);
    expect(await originalFinancialProof(h, f.jobId)).toEqual(before);
    expect(providerCalls).toBe(0);
  }, 60000);
  it("actual known response can reconcile original accounting without erasure keys and cannot attach new content", async () => {
    const f = await capturedSource(h, source),
      original = await originalFinancialProof(h, f.jobId);
    const op = await sourceOperation(
      h,
      {
        ...source,
        id: "new-known-response",
        url: "https://example.test/new-known-response",
        content: "Novel actual known response",
      },
      f,
      async () => {
        vi.stubEnv("INTELLIGENCE_ERASURE_HMAC_KEYRING", "");
      },
    );
    const result = await op.run();
    if (result.state !== "unknown" || !result.retry)
      throw Error("Actual known response persistence handle missing");
    expect(op.calls()).toBe(1);
    expect(await op.execution.reconcile(result.retry, h.cap)).toEqual({
      state: "settled",
      jobId: op.jobId,
      decision: "release",
    });
    const [finality] =
      await h.client`SELECT terminal_kind,dispatch_id FROM intelligence_research_finalities WHERE workspace_id=${op.workspaceId} AND job_id=${op.jobId}`;
    expect(finality.terminal_kind).toBe("result");
    expect(finality.dispatch_id).not.toBeNull();
    expect(
      await h.client`SELECT delivery_id FROM intelligence_research_deliveries WHERE workspace_id=${op.workspaceId} AND job_id=${op.jobId}`,
    ).toHaveLength(0);
    expect(await originalFinancialProof(h, f.jobId)).toEqual(original);
    expect(op.calls()).toBe(1);
    expect(providerCalls).toBe(0);
  }, 60000);
  it("real token recording and complete scrub roll back together; original key replay cannot duplicate erasure effects", async () => {
    const f = await capturedSource(h, source),
      proof = await originalFinancialProof(h, f.jobId),
      name = `owned_erasure_${randomUUID().replaceAll("-", "")}`,
      key = randomUUID();
    const [before] =
      await h.client`SELECT to_jsonb(e) AS row FROM intelligence_evidence e WHERE workspace_id=${f.workspaceId} AND id=${f.evidenceId}`;
    await h.client.unsafe(
      `CREATE FUNCTION ${name}() RETURNS trigger LANGUAGE plpgsql AS $$ DECLARE covered integer; tokens integer; BEGIN IF NEW.workspace_id='${f.workspaceId}'::uuid AND NEW.evidence_id='${f.evidenceId}'::uuid AND NEW.excerpt IS NULL THEN SELECT count(*) INTO covered FROM intelligence_evidence_erasures WHERE workspace_id=NEW.workspace_id AND evidence_id=NEW.evidence_id; SELECT count(*) INTO tokens FROM intelligence_erasure_tombstones WHERE workspace_id=NEW.workspace_id AND evidence_id=NEW.evidence_id; RAISE EXCEPTION 'owned_erasure_before_wipe_coverage_%_tokens_%',covered,tokens USING ERRCODE='P0001'; END IF; RETURN NEW; END $$`,
    );
    await h.client.unsafe(
      `CREATE TRIGGER ${name} BEFORE UPDATE ON intelligence_evidence_revisions FOR EACH ROW EXECUTE FUNCTION ${name}()`,
    );
    const transaction = h.db.transaction.bind(h.db),
      errors: unknown[] = [];
    h.db.transaction = ((...args: Parameters<AppDb["transaction"]>) =>
      transaction(...args).catch((error) => {
        let x: unknown = error;
        const seen = new Set();
        while (x && typeof x === "object" && !seen.has(x)) {
          seen.add(x);
          errors.push(x);
          x = "cause" in x ? x.cause : null;
        }
        throw error;
      })) as AppDb["transaction"];
    try {
      expect((await redact(f, f.evidenceVersion, key)).status).toBe(500);
      expect(errors).toContainEqual(
        expect.objectContaining({
          code: "P0001",
          message: "owned_erasure_before_wipe_coverage_1_tokens_4",
        }),
      );
      expect(
        (
          await h.client`SELECT to_jsonb(e) AS row FROM intelligence_evidence e WHERE workspace_id=${f.workspaceId} AND id=${f.evidenceId}`
        )[0],
      ).toEqual(before);
      expect(
        await h.client`SELECT * FROM intelligence_evidence_erasures WHERE workspace_id=${f.workspaceId}`,
      ).toHaveLength(0);
      expect(
        await h.client`SELECT * FROM intelligence_erasure_tombstones WHERE workspace_id=${f.workspaceId}`,
      ).toHaveLength(0);
    } finally {
      h.db.transaction = transaction;
      await h.client.unsafe(
        `DROP TRIGGER ${name} ON intelligence_evidence_revisions`,
      );
      await h.client.unsafe(`DROP FUNCTION ${name}()`);
    }
    expect((await redact(f, f.evidenceVersion, key)).status).toBe(200);
    const snapshot = async () => {
      const [r] =
        await h.client`SELECT (SELECT generation FROM intelligence_workspace_state WHERE workspace_id=${f.workspaceId}) AS generation,(SELECT count(*)::int FROM intelligence_evidence_erasures WHERE workspace_id=${f.workspaceId}) AS coverage,(SELECT count(*)::int FROM intelligence_erasure_tombstones WHERE workspace_id=${f.workspaceId}) AS tokens,(SELECT count(*)::int FROM intelligence_invalidation_outbox WHERE workspace_id=${f.workspaceId}) AS events,(SELECT count(*)::int FROM identity_audit_events WHERE workspace_id=${f.workspaceId} AND action='intelligence.evidence.redacted') AS audits`;
      return r;
    };
    const after = await snapshot();
    expect(after).toMatchObject({
      coverage: 1,
      tokens: 4,
      events: 1,
      audits: 1,
    });
    expect((await redact(f, f.evidenceVersion, key)).status).toBe(200);
    expect(await snapshot()).toEqual(after);
    expect(await originalFinancialProof(h, f.jobId)).toEqual(proof);
    expect(providerCalls).toBe(0);
  }, 60000);
  it("actual adapter birth requires paired scrub before commit and immutable history cannot be edited or truncated", async () => {
    const f = await capturedSource(h, source);
    let captured = false;
    let failure: unknown;
    try {
      await h.db.transaction(async (tx) => {
        await tx.execute(
          sql`SELECT id FROM identity_workspaces WHERE id=${f.workspaceId}::uuid FOR UPDATE`,
        );
        await h.repo.lockWorkspace(f.workspaceId, executor(tx));
        await createIntelligenceErasurePort().recordEvidenceErasure(
          executor(tx),
          f.workspaceId,
          { evidenceId: f.evidenceId, expectedVersion: f.evidenceVersion },
        );
        const [inside] = await h.repo.raw(
          executor(tx),
          sql`SELECT count(*)::int AS n FROM intelligence_evidence_erasures WHERE workspace_id=${f.workspaceId}::uuid`,
        );
        expect(inside.n).toBe(1);
        captured = true;
        await tx.execute(sql`SET CONSTRAINTS ALL IMMEDIATE`);
      });
    } catch (error) {
      failure = error;
    }
    const causes: unknown[] = [];
    let current = failure;
    while (
      current &&
      typeof current === "object" &&
      !causes.includes(current)
    ) {
      causes.push(current);
      current = "cause" in current ? current.cause : null;
    }
    expect(causes).toContainEqual(
      expect.objectContaining({
        code: "23514",
        message: "erasure_requires_atomic_source_scrub",
      }),
    );
    expect(captured).toBe(true);
    expect(
      await h.client`SELECT * FROM intelligence_evidence_erasures WHERE workspace_id=${f.workspaceId}`,
    ).toHaveLength(0);
    await expect(
      h.client`UPDATE intelligence_evidence SET redacted_at=CURRENT_TIMESTAMP WHERE workspace_id=${f.workspaceId} AND id=${f.evidenceId}`,
    ).rejects.toMatchObject({
      code: "23514",
      message: "erasure_requires_atomic_source_scrub",
    });
    expect((await redact(f)).status).toBe(200);
    for (const table of [
      "intelligence_evidence_erasures",
      "intelligence_erasure_tombstones",
    ]) {
      await expect(
        h.client.unsafe(`UPDATE ${table} SET key_id=key_id`),
      ).rejects.toMatchObject({ code: "23514" });
      await expect(
        h.client.unsafe(`DELETE FROM ${table}`),
      ).rejects.toMatchObject({ code: "23514" });
      await expect(
        h.client.unsafe(`TRUNCATE ${table} CASCADE`),
      ).rejects.toMatchObject({ code: "23514" });
    }
    const other = await h.ownerFixture();
    await expect(
      h.client`INSERT INTO intelligence_evidence_erasures(workspace_id,evidence_id,key_id,protocol,reason) SELECT ${other.workspaceId},evidence_id,key_id,protocol,reason FROM intelligence_evidence_erasures WHERE workspace_id=${f.workspaceId}`,
    ).rejects.toMatchObject({ code: "23514" });
    const rows =
      await h.client`SELECT * FROM intelligence_erasure_tombstones WHERE workspace_id=${f.workspaceId}`;
    expect(rows).toHaveLength(4);
    const safe = JSON.stringify(rows);
    for (const forbidden of [source.id, source.content, source.url, keyA])
      expect(safe).not.toContain(forbidden);
    expect(providerCalls).toBe(0);
  }, 60000);
  it("existing owner purge restriction rolls back parent deletion and preserves the new erasure ledger", async () => {
    const f = await bareErasureOwner(h),
      e = await authorized(h, f.owner, (tx) =>
        h.repo.createManualEvidence(executor(tx), f.workspaceId, {
          excerpt: `Bare exact source ${randomUUID()}`,
        }),
      );
    await authorized(h, f.owner, async (tx) => {
      await tx.execute(
        sql`SELECT id FROM identity_workspaces WHERE id=${f.workspaceId}::uuid FOR UPDATE`,
      );
      await h.repo.lockWorkspace(f.workspaceId, executor(tx));
      await createIntelligenceErasurePort().recordEvidenceErasure(
        executor(tx),
        f.workspaceId,
        { evidenceId: String(e.id), expectedVersion: 1 },
      );
      await tx.execute(
        sql`UPDATE intelligence_evidence_revisions SET excerpt=NULL,payload=NULL,reference_url=NULL,external_id=NULL,dedupe_digest=NULL WHERE workspace_id=${f.workspaceId}::uuid AND evidence_id=${e.id}::uuid`,
      );
      await tx.execute(
        sql`UPDATE intelligence_evidence SET redacted_at=CURRENT_TIMESTAMP,provider=NULL,provider_version=NULL,external_id=NULL,identity_digest=NULL,version=version+1 WHERE workspace_id=${f.workspaceId}::uuid AND id=${e.id}::uuid`,
      );
    });
    expect(
      await h.client`SELECT * FROM intelligence_evidence_erasures WHERE workspace_id=${f.workspaceId}`,
    ).toHaveLength(1);
    await expect(
      h.client`DELETE FROM identity_workspaces WHERE id=${f.workspaceId}`,
    ).rejects.toMatchObject({
      code: "23514",
      message: "Research workspace absent",
    });
    expect(
      await h.client`SELECT id FROM identity_workspaces WHERE id=${f.workspaceId}`,
    ).toHaveLength(1);
    expect(
      await h.client`SELECT * FROM intelligence_evidence_erasures WHERE workspace_id=${f.workspaceId}`,
    ).toHaveLength(1);
    expect(
      (
        await h.client`SELECT count(*)::int AS n FROM intelligence_erasure_tombstones WHERE workspace_id=${f.workspaceId}`
      )[0].n,
    ).toBeGreaterThan(0);
    expect(providerCalls).toBe(0);
  }, 60000);
  it("actual populated33 to34 preserves prior data and fails new content closed for irrecoverable erased legacy history", async () => {
    await h.close();
    bound.db = undefined;
    if (!url) throw Error("explicit URL");
    h = await openResearchFixture(url, 33);
    bound.db = h.db;
    await configureDefaultDeliveryWorkflow();
    keys();
    vi.stubEnv("INTELLIGENCE_IDEMPOTENCY_HMAC_KEY", erasureDigestSecret);
    const old = await capturedSource(h, source);
    await authorized(h, old.owner, (tx) =>
      h.repo.scrubEvidence(
        executor(tx),
        old.workspaceId,
        old.evidenceId,
        old.evidenceVersion,
      ),
    );
    const current = await sourceOperation(
      h,
      {
        ...source,
        id: "second-current-source",
        url: "https://example.test/second-current-source",
        content: "Different still-present old-schema source",
      },
      old,
    );
    expect(await current.run()).toEqual({
      state: "settled",
      jobId: current.jobId,
      decision: "capture",
    });
    const unknown = await sourceOperation(
      h,
      { ...source, id: "unknown" },
      old,
      async () => {
        throw Error("Controlled actual unknown old-schema response");
      },
    );
    expect((await unknown.run()).state).toBe("unknown");
    expect(unknown.calls()).toBe(1);
    const migration = await readFile(
      new URL(
        "../../../../drizzle/0047_intelligence_erasure_suppression.sql",
        import.meta.url,
      ),
      "utf8",
    );
    expect(createHash("sha256").update(migration).digest("hex")).toBe(
      "64ddf55bd91af7cebd4be20b730478ad806daafb72dbcbef755c99bd27e4e218",
    );
    const before = await erasureSnapshot(h);
    expect(Object.keys(before)).toHaveLength(241);
    const ledger =
      await h.client`SELECT id,hash,created_at::text AS created_at FROM __drizzle_migrations ORDER BY id`;
    expect(ledger).toHaveLength(33);
    await h.upgrade(34);
    const after = await erasureSnapshot(h);
    expect(Object.keys(after)).toHaveLength(243);
    expect(after.intelligence_evidence_erasures.count).toBe(0);
    expect(after.intelligence_erasure_tombstones.count).toBe(0);
    for (const [table, rows] of Object.entries(before))
      expect(after[table], table).toEqual(rows);
    const appended =
      await h.client`SELECT id,hash,created_at::text AS created_at FROM __drizzle_migrations ORDER BY id`;
    expect(appended).toHaveLength(34);
    expect([...appended.slice(0, 33)]).toEqual([...ledger]);
    await h.upgrade(34);
    expect(await erasureSnapshot(h)).toEqual(after);
    expect([
      ...(await h.client`SELECT id,hash,created_at::text AS created_at FROM __drizzle_migrations ORDER BY id`),
    ]).toEqual([...appended]);
    await expect(
      h.client`INSERT INTO intelligence_evidence_erasures(workspace_id,evidence_id,key_id,protocol,reason) VALUES(${old.workspaceId},${old.evidenceId},${parseErasureKeyring(JSON.stringify({ active: keyA, retained: [] })).active.id},'intelligence-erasure-v1','redacted')`,
    ).rejects.toMatchObject({
      code: "23514",
      message: "erasure_requires_original_source",
    });
    await expect(
      authorized(h, old.owner, (tx) =>
        h.repo.createManualEvidence(executor(tx), old.workspaceId, {
          excerpt: "New content with missing legacy coverage",
        }),
      ),
    ).rejects.toMatchObject({
      code: "unavailable",
      reason: "erasure_history_unavailable",
    });
    const [live] =
      await h.client`SELECT e.id,e.version FROM intelligence_research_deliveries d JOIN intelligence_evidence e ON e.workspace_id=d.workspace_id AND e.id=d.evidence_id WHERE d.workspace_id=${current.workspaceId} AND d.job_id=${current.jobId}`;
    // Bind only this request to the attested historical repository. The route
    // still uses the real membership transaction, erasure key and audit.
    const composition = await import("./runtime");
    const actual = composition.getIntelligenceRuntime;
    const historical = vi
      .spyOn(composition, "getIntelligenceRuntime")
      .mockImplementationOnce(() => {
        const runtime = actual();
        if (!runtime) throw Error("Missing Intelligence runtime");
        return { ...runtime, repository: h.repo };
      });
    try {
      const response = await redact({
        ...old,
        evidenceId: String(live.id),
        evidenceVersion: Number(live.version),
      });
      expect(historical).toHaveBeenCalledTimes(1);
      expect(response.status).toBe(200);
      expect(response.body.data.localComplete).toBe(true);
    } finally {
      historical.mockRestore();
    }
    expect(
      await h.client`SELECT * FROM intelligence_evidence_erasures WHERE workspace_id=${old.workspaceId} AND evidence_id=${old.evidenceId}`,
    ).toHaveLength(0);
    const erasureProof = async () => ({
      coverage: [
        ...(await h.client`SELECT key_id,reason,protocol FROM intelligence_evidence_erasures WHERE workspace_id=${old.workspaceId} AND evidence_id=${live.id}`),
      ],
      tokens: [
        ...(await h.client`SELECT key_id,token_kind,provider,digest FROM intelligence_erasure_tombstones WHERE workspace_id=${old.workspaceId} AND evidence_id=${live.id} ORDER BY key_id,token_kind,provider,digest`),
      ],
    });
    const recorded = await erasureProof();
    expect(recorded.coverage).toHaveLength(1);
    expect(recorded.tokens.length).toBeGreaterThan(0);
    await h.upgrade();
    expect(await erasureProof()).toEqual(recorded);
    const completed =
      await h.client`SELECT id,hash,created_at::text AS created_at FROM __drizzle_migrations ORDER BY id`;
    expect(completed).toHaveLength(h.registeredMigrationEntryCount);
    expect([...completed.slice(0, 34)]).toEqual([...appended]);
    expect(
      await h.client`SELECT window_start,window_end,limitations,excerpt FROM intelligence_evidence_revisions WHERE workspace_id=${old.workspaceId} AND evidence_id=${live.id}`,
    ).toEqual([
      {
        window_start: null,
        window_end: null,
        limitations: null,
        excerpt: null,
      },
    ]);
    await expect(
      authorized(h, old.owner, (tx) =>
        h.repo.createManualEvidence(executor(tx), old.workspaceId, {
          excerpt: "New content still needs complete erasure history",
        }),
      ),
    ).rejects.toMatchObject({
      code: "unavailable",
      reason: "erasure_history_unavailable",
    });
    if (process.env.W03_ERASURE_EVIDENCE_DIRECTORY)
      await writeFile(
        `${process.env.W03_ERASURE_EVIDENCE_DIRECTORY}/w03-erasure-populated33to34.json`,
        `${JSON.stringify(
          {
            from: 33,
            to: 34,
            sourceHash: createHash("sha256").update(migration).digest("hex"),
            oldTables: 241,
            newTables: 243,
            legacyRedactedHistoryNotBackfilled: true,
            contentFailedClosed: true,
            priorLedgerPreserved: true,
            rerunNoop: true,
            actualUnknownJob: unknown.jobId,
            oldData: Object.fromEntries(
              Object.entries(before).map(([table, r]) => [
                table,
                {
                  count: r.count,
                  hash: createHash("sha256").update(r.body).digest("hex"),
                },
              ]),
            ),
          },
          null,
          2,
        )}\n`,
      );
    expect(providerCalls).toBe(0);
  }, 60000);
  it("pre0047 actual33 already rejects the same bare-source parent purge without any erasure ledger", async () => {
    await h.close();
    bound.db = undefined;
    if (!url) throw Error("explicit URL");
    h = await openResearchFixture(url, 33);
    bound.db = h.db;
    keys();
    const f = await bareErasureOwner(h),
      e = await authorized(h, f.owner, (tx) =>
        h.repo.createManualEvidence(executor(tx), f.workspaceId, {
          excerpt: "Actual pre0047 bare source",
        }),
      );
    await authorized(h, f.owner, async (tx) => {
      await tx.execute(
        sql`UPDATE intelligence_evidence_revisions SET excerpt=NULL,payload=NULL,reference_url=NULL,external_id=NULL,dedupe_digest=NULL WHERE workspace_id=${f.workspaceId}::uuid AND evidence_id=${e.id}::uuid`,
      );
      await tx.execute(
        sql`UPDATE intelligence_evidence SET redacted_at=CURRENT_TIMESTAMP,provider=NULL,provider_version=NULL,external_id=NULL,identity_digest=NULL,version=version+1 WHERE workspace_id=${f.workspaceId}::uuid AND id=${e.id}::uuid`,
      );
    });
    const [absent] =
      await h.client`SELECT to_regclass(${`${h.namespace}.intelligence_evidence_erasures`}) IS NULL AS missing`;
    expect(absent.missing).toBe(true);
    await expect(
      h.client`DELETE FROM identity_workspaces WHERE id=${f.workspaceId}`,
    ).rejects.toMatchObject({
      code: "23514",
      message: "Research workspace absent",
    });
    expect(
      await h.client`SELECT id FROM identity_workspaces WHERE id=${f.workspaceId}`,
    ).toHaveLength(1);
    expect(
      await h.client`SELECT id FROM intelligence_evidence WHERE workspace_id=${f.workspaceId} AND id=${e.id}`,
    ).toHaveLength(1);
    expect(providerCalls).toBe(0);
  }, 60000);

  function instrument(
    after: (text: string, pid: number) => Promise<void>,
    begin: (pid: number) => void = () => {},
  ) {
    const transaction = h.db.transaction.bind(h.db);
    h.db.transaction = ((run: Parameters<AppDb["transaction"]>[0]) =>
      transaction(async (tx) => {
        const [backend] = await h.repo.raw(
          executor(tx),
          sql`SELECT pg_backend_pid() AS pid`,
        );
        const pid = Number(backend.pid);
        begin(pid);
        const execute = tx.execute.bind(tx);
        tx.execute = ((query: Parameters<AppTx["execute"]>[0]) => {
          const text = new PgDialect().sqlToQuery(query as SQL).sql;
          return Promise.resolve(execute(query)).then(async (value) => {
            await after(text, pid);
            return value;
          });
        }) as unknown as AppTx["execute"];
        return run(tx);
      })) as AppDb["transaction"];
    return () => {
      h.db.transaction = transaction;
    };
  }
  async function blockedBy(waiter: () => number, holder: () => number) {
    const until = Date.now() + 2000;
    while (Date.now() < until) {
      if (waiter() && holder()) {
        const [row] =
          await h.client`SELECT pg_blocking_pids(${waiter()}) AS blockers`;
        if ((row.blockers as number[]).includes(holder())) return true;
      }
      await new Promise((resolve) => setTimeout(resolve, 10));
    }
    return false;
  }
  it("actual producer-first commit wins the fence, stale erasure rejects, and fresh owner retry captures every committed revision", async () => {
    const f = await capturedSource(h, source),
      original = await originalFinancialProof(h, f.jobId),
      next = await sourceOperation(
        h,
        {
          ...source,
          content: "Actual newer response during versioned erasure race",
          url: "https://example.test/concurrent-new-revision",
        },
        f,
      );
    let release = () => {},
      ready = () => {},
      paused = false,
      producerPid = 0,
      redactorPid = 0;
    const gate = new Promise<void>((r) => {
        release = r;
      }),
      seen = new Promise<void>((r) => {
        ready = r;
      });
    const restore = instrument(
      async (text, pid) => {
        if (
          !paused &&
          text.includes("INSERT INTO intelligence_evidence_revisions")
        ) {
          paused = true;
          producerPid = pid;
          ready();
          await gate;
        }
      },
      (pid) => {
        if (paused && pid !== producerPid) redactorPid = pid;
      },
    );
    const producing = next.run().then(
      (value) => ({ ok: true as const, value }),
      (error) => ({ ok: false as const, error }),
    );
    let deleting:
      | Promise<
          | { ok: true; value: Awaited<ReturnType<typeof redact>> }
          | { ok: false; error: unknown }
        >
      | undefined;
    let timer: ReturnType<typeof setTimeout> | undefined,
      failure: unknown,
      observed = false;
    try {
      await Promise.race([
        seen,
        new Promise<never>((_, reject) => {
          timer = setTimeout(
            () =>
              reject(Error("Actual provider revision commit barrier missing")),
            2500,
          );
        }),
      ]);
      if (timer) clearTimeout(timer);
      deleting = redact(f).then(
        (value) => ({ ok: true as const, value }),
        (error) => ({ ok: false as const, error }),
      );
      observed = await blockedBy(
        () => redactorPid,
        () => producerPid,
      );
      expect(observed).toBe(true);
    } catch (error) {
      failure = error;
    } finally {
      if (timer) clearTimeout(timer);
      release();
    }
    const produced = await producing,
      deleted = await deleting;
    restore();
    if (failure) throw failure;
    if (!produced.ok) throw produced.error;
    if (!deleted?.ok) throw deleted?.error ?? Error("Redaction did not start");
    expect(produced.value).toEqual({
      state: "settled",
      jobId: next.jobId,
      decision: "capture",
    });
    expect(deleted.value.status).toBe(409);
    expect(
      await h.client`SELECT * FROM intelligence_evidence_erasures WHERE workspace_id=${f.workspaceId}`,
    ).toHaveLength(0);
    const [head] =
      await h.client`SELECT version,current_revision FROM intelligence_evidence WHERE workspace_id=${f.workspaceId} AND id=${f.evidenceId}`;
    expect(head.current_revision).toBe(2);
    const newerProof = await originalFinancialProof(h, next.jobId);
    expect(
      (await redact({ ...f, evidenceVersion: Number(head.version) })).status,
    ).toBe(200);
    const revisions =
      await h.client`SELECT excerpt,reference_url,payload FROM intelligence_evidence_revisions WHERE workspace_id=${f.workspaceId} AND evidence_id=${f.evidenceId}`;
    expect(revisions).toHaveLength(2);
    for (const row of revisions)
      expect(row).toEqual({
        excerpt: null,
        reference_url: null,
        payload: null,
      });
    expect(await originalFinancialProof(h, f.jobId)).toEqual(original);
    expect(await originalFinancialProof(h, next.jobId)).toEqual(newerProof);
    expect(providerCalls).toBe(0);
  }, 60000);
  it("actual redaction-first commit fences a concurrent fresh admission and its later real response is suppressed", async () => {
    const f = await capturedSource(h, source),
      original = await originalFinancialProof(h, f.jobId);
    let release = () => {},
      ready = () => {},
      paused = false,
      redactorPid = 0,
      admissionPid = 0;
    const gate = new Promise<void>((r) => {
        release = r;
      }),
      seen = new Promise<void>((r) => {
        ready = r;
      });
    const restore = instrument(
      async (text, pid) => {
        if (
          !paused &&
          text.includes("UPDATE intelligence_evidence SET redacted_at")
        ) {
          paused = true;
          redactorPid = pid;
          ready();
          await gate;
        }
      },
      (pid) => {
        if (paused && pid !== redactorPid) admissionPid = pid;
      },
    );
    const deleting = redact(f).then(
      (value) => ({ ok: true as const, value }),
      (error) => ({ ok: false as const, error }),
    );
    let admission:
      | Promise<
          | { ok: true; value: Awaited<ReturnType<typeof sourceOperation>> }
          | { ok: false; error: unknown }
        >
      | undefined;
    let timer: ReturnType<typeof setTimeout> | undefined,
      failure: unknown,
      observed = false;
    try {
      await Promise.race([
        seen,
        new Promise<never>((_, reject) => {
          timer = setTimeout(
            () => reject(Error("Actual erasure commit barrier missing")),
            2500,
          );
        }),
      ]);
      if (timer) clearTimeout(timer);
      admission = sourceOperation(h, source, f).then(
        (value) => ({ ok: true as const, value }),
        (error) => ({ ok: false as const, error }),
      );
      observed = await blockedBy(
        () => admissionPid,
        () => redactorPid,
      );
      expect(observed).toBe(true);
    } catch (error) {
      failure = error;
    } finally {
      if (timer) clearTimeout(timer);
      release();
    }
    const erased = await deleting,
      accepted = await admission;
    restore();
    if (failure) throw failure;
    if (!erased.ok) throw erased.error;
    if (!accepted?.ok)
      throw accepted?.error ?? Error("Fresh admission did not start");
    expect(erased.value.status).toBe(200);
    await suppressed(accepted.value);
    expect(
      await h.client`SELECT id FROM intelligence_evidence WHERE workspace_id=${f.workspaceId} AND redacted_at IS NULL`,
    ).toHaveLength(0);
    expect(await originalFinancialProof(h, f.jobId)).toEqual(original);
    expect(providerCalls).toBe(0);
  }, 60000);
});
