/** Narrow native helpers; no production ports or outcomes are replaced. */
import { randomUUID } from "node:crypto";
import { parseResearchKeyring } from "../application/pilot-research-keyring";
import { admitPilotSourceResearch } from "./pilot-research-admission";
import { createPilotResearchExecutionService } from "./pilot-research-execution";
import type { ResearchFixture } from "./pilot-research-protocol.test-fixture";
import { authorized, executor } from "./planning-default-delivery.test-fixture";
export async function sourceFixture(h: ResearchFixture) {
  const f = await h.ownerFixture();
  const evidence = await authorized(h, f.owner, (tx) =>
    h.repo.createManualEvidence(executor(tx), f.workspaceId, {
      excerpt: "Owned retry-reporting private source",
    }),
  );
  return { ...f, evidence: String(evidence.id) };
}
export async function correctionFixture(h: ResearchFixture) {
  const f = await sourceFixture(h);
  await authorized(h, f.owner, (tx) =>
    h.repo.correctManualEvidence(executor(tx), f.workspaceId, f.evidence, 1, {
      excerpt: "Owned original correction",
    }),
  );
  return f;
}
export async function installAckFault(h: ResearchFixture, workspaceId: string) {
  const name = `owned_retry_${randomUUID().replaceAll("-", "")}`;
  await h.client.unsafe(
    `CREATE FUNCTION ${name}() RETURNS trigger LANGUAGE plpgsql AS $$ DECLARE receipts integer; BEGIN IF NEW.workspace_id='${workspaceId}'::uuid THEN SELECT count(*) INTO receipts FROM planning_intelligence_invalidation_receipts WHERE event_id=NEW.id; RAISE EXCEPTION 'owned_retry_ack_after_receipt_%',receipts USING ERRCODE='P0001'; END IF; RETURN NEW; END $$`,
  );
  await h.client.unsafe(
    `CREATE TRIGGER ${name} BEFORE UPDATE OF acknowledged_at ON intelligence_invalidation_outbox FOR EACH ROW EXECUTE FUNCTION ${name}()`,
  );
  return async () => {
    await h.client.unsafe(
      `DROP TRIGGER ${name} ON intelligence_invalidation_outbox`,
    );
    await h.client.unsafe(`DROP FUNCTION ${name}()`);
  };
}
export async function snapshotResearchData(h: ResearchFixture) {
  const tables =
    await h.client`SELECT tablename FROM pg_tables WHERE schemaname=${h.namespace} AND tablename<>'__drizzle_migrations' ORDER BY tablename`;
  const result: Record<string, { body: string; count: number }> = {};
  for (const t of tables) {
    const [r] =
      await h.client`SELECT coalesce(jsonb_agg(${t.tablename === "intelligence_invalidation_outbox" ? h.client.unsafe("to_jsonb(t)-'next_attempt_at'") : h.client.unsafe("to_jsonb(t)")} ORDER BY to_jsonb(t)::text),'[]'::jsonb)::text AS body,count(*)::int AS count FROM ${h.client(String(t.tablename))} t`;
    result[String(t.tablename)] = {
      body: String(r.body),
      count: Number(r.count),
    };
  }
  return result;
}
/** Genuine controlled source admission/unknown outcome; no fabricated settlement proof. */
export async function uncertainResearchFixture(h: ResearchFixture) {
  const keyring = parseResearchKeyring(
    JSON.stringify({
      active: Buffer.alloc(32, 19).toString("base64url"),
      retained: [],
    }),
  );
  // Controlled isolated producer configuration, not operational privacy activation.
  const config = {
      metaReady: false,
      tavilyReady: true,
      analysisReady: false,
      workerReady: true,
      privacyReady: true,
      maxCompetitors: 10,
    },
    revision = "c".repeat(64),
    owner = await h.ownerFixture();
  const job = await h.db.transaction((tx) =>
    admitPilotSourceResearch({
      tx,
      current: owner.owner,
      keyring,
      ports: h.runtime,
      command: {
        type: "customer_sources",
        query: "Controlled existing unknown original commitment",
      },
      requestKey: randomUUID(),
      config,
      configRevision: revision,
      repository: h.repo,
    }),
  );
  let calls = 0;
  const execution = createPilotResearchExecutionService({
    db: h.db,
    ports: h.runtime,
    repository: h.repo,
    readConfiguration: () => ({ config, revision, keyring }),
    digestSecret: "synthetic-native-content-dedup-secret",
    tavily: {
      apiKey: "synthetic-native-test-key",
      fetch: async () => {
        calls++;
        throw Error("Controlled actual lost source-provider response");
      },
      timeoutMs: 1000,
    },
  });
  const outcome = await execution.execute(
    { workspaceId: owner.workspaceId, jobId: job.id },
    h.cap,
  );
  return { ...owner, jobId: job.id, outcome, calls: () => calls };
}
export async function financialSnapshot(h: ResearchFixture) {
  const tables = [
    "billing_operations",
    "billing_allocations",
    "billing_credit_lots",
    "billing_pilot_reservations",
    "billing_pilot_reservation_lines",
    "billing_pilot_usage",
    "billing_pilot_capacity_effects",
    "billing_pilot_storage_effects",
  ];
  const rows: Record<string, unknown> = {};
  for (const table of tables) {
    const [r] =
      await h.client`SELECT coalesce(jsonb_agg(to_jsonb(t) ORDER BY to_jsonb(t)::text),'[]'::jsonb)::text AS body FROM ${h.client(table)} t`;
    rows[table] = r.body;
  }
  return rows;
}
