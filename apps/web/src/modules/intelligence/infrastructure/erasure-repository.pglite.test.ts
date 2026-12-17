import { randomUUID } from "node:crypto";
import { PGlite } from "@electric-sql/pglite";
import { sql } from "drizzle-orm";
import { drizzle } from "drizzle-orm/pglite";
import { afterAll, beforeAll, beforeEach, expect, it } from "vitest";
import type { ErasureContent } from "../application/erasure";
import type { AppTxExecutor } from "./drizzle-repository";
import { createIntelligenceErasurePort } from "./erasure-repository";

// Storage/adapter behavior only. Canonical0047 birth/immutability/CAS/financial
// and concurrency acceptance is the genuine-producer native suite's scope.
const client = new PGlite(),
  db = drizzle(client),
  ws = randomUUID();
const a = Buffer.alloc(32, 31).toString("base64url"),
  b = Buffer.alloc(32, 32).toString("base64url");
const port = (active = a, retained: string[] = []) =>
  createIntelligenceErasurePort(() => JSON.stringify({ active, retained }));
const known: ErasureContent = {
  provider: "tavily",
  providerVersion: "search",
  externalId: "known",
  excerpt: "Known source text",
  referenceUrl: "https://example.test/known",
  payload: { publishedDate: "2026-01-01" },
};
beforeAll(async () => {
  await client.exec(`CREATE TABLE intelligence_evidence(workspace_id uuid,id uuid,version int,redacted_at timestamptz,provider text,provider_version text,external_id text,PRIMARY KEY(workspace_id,id));
 CREATE TABLE intelligence_evidence_revisions(workspace_id uuid,evidence_id uuid,revision int,provider text,provider_version text,external_id text,excerpt text,reference_url text,payload jsonb,window_start timestamptz,window_end timestamptz,limitations text);
 CREATE TABLE intelligence_evidence_erasures(workspace_id uuid,evidence_id uuid,key_id text,protocol text,reason text,created_at timestamptz DEFAULT now(),PRIMARY KEY(workspace_id,evidence_id));
 CREATE TABLE intelligence_erasure_tombstones(workspace_id uuid,evidence_id uuid,key_id text,token_kind text,provider text,provider_version text,digest text,created_at timestamptz DEFAULT now());`);
});
beforeEach(() =>
  client.exec(
    "TRUNCATE intelligence_erasure_tombstones,intelligence_evidence_erasures,intelligence_evidence_revisions,intelligence_evidence",
  ),
);
afterAll(() => client.close());
async function seed(content: ErasureContent = known) {
  const id = randomUUID();
  await client.query(
    "INSERT INTO intelligence_evidence VALUES($1,$2,1,NULL,$3,$4,$5)",
    [ws, id, content.provider, content.providerVersion, content.externalId],
  );
  await client.query(
    "INSERT INTO intelligence_evidence_revisions VALUES($1,$2,1,$3,$4,$5,$6,$7,$8)",
    [
      ws,
      id,
      content.provider,
      content.providerVersion,
      content.externalId,
      content.excerpt,
      content.referenceUrl,
      JSON.stringify(content.payload),
    ],
  );
  return id;
}
async function erase(id: string, adapter = port()) {
  await db.transaction(async (raw) => {
    await adapter.recordEvidenceErasure(raw as unknown as AppTxExecutor, ws, {
      evidenceId: id,
      expectedVersion: 1,
    });
    await raw.execute(
      sql`UPDATE intelligence_evidence SET redacted_at=now(),provider=NULL,provider_version=NULL,external_id=NULL WHERE workspace_id=${ws}::uuid AND id=${id}::uuid`,
    );
    await raw.execute(
      sql`UPDATE intelligence_evidence_revisions SET external_id=NULL,excerpt=NULL,reference_url=NULL,payload=NULL WHERE workspace_id=${ws}::uuid AND evidence_id=${id}::uuid`,
    );
  });
}
it("records all historical identities/content before wiping and blocks manual/version/new-URL repeats", async () => {
  const id = await seed();
  await client.query(
    "INSERT INTO intelligence_evidence_revisions VALUES($1,$2,2,'tavily','old-adapter','old-id','Old source content','https://example.test/old',NULL)",
    [ws, id],
  );
  await erase(id);
  const input = [
    {
      ...known,
      providerVersion: "new-adapter",
      excerpt: "changed",
      referenceUrl: "https://example.test/new",
    },
    {
      ...known,
      provider: null,
      providerVersion: null,
      externalId: null,
      referenceUrl: null,
      payload: null,
    },
    {
      ...known,
      externalId: null,
      excerpt: "novel",
      referenceUrl: "https://example.test/old",
    },
    {
      ...known,
      externalId: null,
      referenceUrl: null,
      excerpt: "Old source content",
      payload: null,
    },
    {
      ...known,
      externalId: null,
      referenceUrl: "https://example.test/novel",
      excerpt: "Novel owner input",
    },
  ];
  expect([
    ...(await port().suppressedContentIndices(
      db as unknown as AppTxExecutor,
      ws,
      input,
    )),
  ]).toEqual([0, 1, 2, 3]);
  expect([
    ...(await port().suppressedContentIndices(
      db as unknown as AppTxExecutor,
      randomUUID(),
      input,
    )),
  ]).toEqual([]);
});
it("retains old-key lookup but permits further active-key erasure when old lookup keys are missing", async () => {
  await erase(await seed());
  expect([
    ...(await port(b, [a]).suppressedContentIndices(
      db as unknown as AppTxExecutor,
      ws,
      [known],
    )),
  ]).toEqual([0]);
  await expect(
    port(b).requireContentAvailable(db as unknown as AppTxExecutor, ws),
  ).rejects.toMatchObject({ reason: "erasure_required_key_unavailable" });
  await erase(
    await seed({
      ...known,
      externalId: "second",
      excerpt: "second",
      referenceUrl: null,
    }),
    port(b),
  );
  expect(
    (
      await client.query(
        "SELECT count(*)::int AS n FROM intelligence_evidence_erasures",
      )
    ).rows,
  ).toEqual([{ n: 2 }]);
});
it("fails content closed on uncovered historical redaction, yet allows real further erasure with zero tokens", async () => {
  const lost = await seed();
  await client.query(
    "UPDATE intelligence_evidence SET redacted_at=now(),provider=NULL,provider_version=NULL,external_id=NULL WHERE id=$1",
    [lost],
  );
  await expect(
    port().requireContentAvailable(db as unknown as AppTxExecutor, ws),
  ).rejects.toMatchObject({ reason: "erasure_history_unavailable" });
  const empty = await seed({
    provider: null,
    providerVersion: null,
    externalId: null,
    excerpt: null,
    referenceUrl: null,
    payload: null,
  });
  await erase(empty);
  expect(
    (
      await client.query(
        "SELECT evidence_id FROM intelligence_evidence_erasures",
      )
    ).rows,
  ).toEqual([{ evidence_id: empty }]);
  expect(
    (
      await client.query(
        "SELECT count(*)::int AS n FROM intelligence_erasure_tombstones",
      )
    ).rows,
  ).toEqual([{ n: 0 }]);
  await expect(
    port().recordEvidenceErasure(db as unknown as AppTxExecutor, ws, {
      evidenceId: lost,
      expectedVersion: 1,
    }),
  ).rejects.toMatchObject({ code: "not_found" });
});
it("rolls recorded coverage and tokens back with a later transaction failure", async () => {
  const id = await seed();
  await expect(
    db.transaction(async (tx) => {
      await port().recordEvidenceErasure(tx as unknown as AppTxExecutor, ws, {
        evidenceId: id,
        expectedVersion: 1,
      });
      throw Error("controlled after-token fault");
    }),
  ).rejects.toThrow("controlled after-token fault");
  expect(
    (
      await client.query(
        "SELECT count(*)::int AS n FROM intelligence_evidence_erasures",
      )
    ).rows,
  ).toEqual([{ n: 0 }]);
  expect(
    (
      await client.query(
        "SELECT count(*)::int AS n FROM intelligence_erasure_tombstones",
      )
    ).rows,
  ).toEqual([{ n: 0 }]);
  expect(
    (await client.query("SELECT redacted_at FROM intelligence_evidence")).rows,
  ).toEqual([{ redacted_at: null }]);
});
