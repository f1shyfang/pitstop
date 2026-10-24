import { randomUUID } from "node:crypto";
import { readFile } from "node:fs/promises";
import { resolve } from "node:path";
import { drizzle } from "drizzle-orm/postgres-js";
import postgres from "postgres";
import { describe, expect, it } from "vitest";
import { createIntelligenceHandlers } from "../presentation/handlers";
import {
  type AppTxExecutor,
  IntelligenceRepository,
} from "./drizzle-repository";

const connectionString = process.env.TEST_DATABASE_URL;
const verified = process.env.INTELLIGENCE_TEST_DATABASE_CONFIRMED === "1";
const enabled = Boolean(connectionString && verified);
describe.skipIf(!enabled)(
  "intelligence PostgreSQL migration constraints",
  () => {
    it("applies only to an explicitly confirmed disposable target and enforces tenant-keyed constraints", async () => {
      if (!connectionString) throw new Error("explicit_test_database_required");
      const target = new URL(connectionString);
      if (
        /neon\.tech$/u.test(target.hostname) ||
        /prod|production|live/iu.test(target.pathname) ||
        target.username === "neondb_owner"
      )
        throw new Error("refusing_production_like_test_database");
      const sql = postgres(connectionString, { max: 1, prepare: false });
      try {
        const suffix = randomUUID().replaceAll("-", "");
        const schema = `intelligence_test_${suffix}`;
        await sql`CREATE SCHEMA ${sql(schema)}`;
        try {
          await sql`SET search_path TO ${sql(schema)}`;
          // Test-only stand-ins for Identity 0002 parent tables; never part of 0004.
          await sql.unsafe(
            "CREATE TABLE users(id uuid PRIMARY KEY); CREATE TABLE identity_workspaces(id uuid PRIMARY KEY)",
          );
          const migration = await readFile(
            resolve(
              process.cwd(),
              "src/modules/intelligence/infrastructure/migrations/0004_intelligence.sql",
            ),
            "utf8",
          );
          await sql.unsafe(migration);
          const db = drizzle(sql);
          const repository = new IntelligenceRepository((_workspace, run) =>
            db.transaction((tx) => run(tx as unknown as AppTxExecutor)),
          );
          const handlers = createIntelligenceHandlers({
            requireActor: async () => ({
              userId: "10000000-0000-4000-8000-000000000001",
              clerkUserId: "test-member",
              sessionId: "test-session",
            }),
            withWorkspace: async (actor, workspaceId, required, work) =>
              db.transaction(async (tx) => {
                return work(
                  {
                    workspaceId,
                    userId: actor.userId,
                    role: required === "owner" ? "owner" : "member",
                  },
                  tx as unknown as AppTxExecutor,
                );
              }),
            guardMutation: () => {},
            repository,
            idempotencySecret: "integration-only-test-hmac-key-32-bytes",
          });
          const workspaceA = randomUUID();
          const workspaceB = randomUUID();
          await sql`INSERT INTO users(id) VALUES ('10000000-0000-4000-8000-000000000001')`;
          await sql`INSERT INTO identity_workspaces(id) VALUES (${workspaceA}),(${workspaceB})`;
          const post = (workspaceId: string, key: string, body: unknown) =>
            handlers.createCompetitor(
              new Request(
                `https://local.test/api/intelligence/workspaces/${workspaceId}/competitors`,
                {
                  method: "POST",
                  headers: {
                    "content-type": "application/json",
                    "idempotency-key": key,
                    origin: "https://local.test",
                    "sec-fetch-site": "same-origin",
                  },
                  body: JSON.stringify(body),
                },
              ),
              workspaceId,
            );
          const keyA = "create-competitor-000001";
          const first = await post(workspaceA, keyA, {
            name: "Acme",
            website: "acme.example",
          });
          const firstBody = await first.json();
          expect(first.status).toBe(201);
          const replay = await post(workspaceA, keyA, {
            name: "Acme",
            website: "acme.example",
          });
          expect((await replay.json()).data.id).toBe(firstBody.data.id);
          await expect(
            post(workspaceA, keyA, { name: "Other" }),
          ).resolves.toMatchObject({ status: 409 });
          const foreign = await handlers.listCompetitors(
            new Request("https://local.test", { method: "GET" }),
            workspaceB,
          );
          expect((await foreign.json()).data).toEqual([]);
          const duplicate = await post(workspaceA, "create-competitor-000002", {
            name: "Another",
            website: "https://acme.example",
          });
          expect(duplicate.status).toBe(409);

          const putAudiences = (body: unknown) =>
            handlers.audiences(
              new Request("https://local.test", {
                method: "PUT",
                headers: {
                  "content-type": "application/json",
                  "idempotency-key": `audiences-${randomUUID()}`,
                  origin: "https://local.test",
                  "sec-fetch-site": "same-origin",
                },
                body: JSON.stringify(body),
              }),
              workspaceA,
            );
          const initialSet = await putAudiences({
            expectedSetVersion: 1,
            items: [
              { clientRowKey: "row-a", name: "Audience A" },
              { clientRowKey: "row-b", name: "Audience B" },
            ],
          });
          expect(initialSet.status).toBe(200);
          const initialBody = await initialSet.json();
          const [a, b] = initialBody.data.items as Array<{
            id: string;
            name: string;
            version: number;
          }>;
          const swapped = await putAudiences({
            expectedSetVersion: 2,
            items: [
              { id: a.id, name: "Audience B" },
              { id: b.id, name: "Audience A" },
            ],
          });
          expect(swapped.status).toBe(200);
          const swapBody = await swapped.json();
          expect(
            swapBody.data.items.map((item: { id: string }) => item.id),
          ).toEqual([a.id, b.id]);
          expect(
            swapBody.data.items.map((item: { name: string }) => item.name),
          ).toEqual(["Audience B", "Audience A"]);
          expect(
            (await putAudiences({ expectedSetVersion: 2, items: [] })).status,
          ).toBe(409);

          const mutate = (
            method: string,
            key: string,
            body: unknown,
            route: "evidence" | "insights",
            id?: string,
          ) => {
            const request = new Request("https://local.test", {
              method,
              headers: {
                "content-type": "application/json",
                "idempotency-key": key,
                origin: "https://local.test",
                "sec-fetch-site": "same-origin",
              },
              body: JSON.stringify(body),
            });
            return route === "evidence"
              ? handlers.evidence(request, workspaceA, id)
              : handlers.insights(request, workspaceA, id);
          };
          const createdEvidence = await mutate(
            "POST",
            "manual-evidence-create-0001",
            {
              excerpt: "Private customer quote",
              referenceUrl: "https://example.test/review",
            },
            "evidence",
          );
          expect(createdEvidence.status).toBe(201);
          const evidence = (await createdEvidence.json()).data as {
            id: string;
            revision: number;
            version: number;
          };
          const evidenceId = evidence.id;
          const createdInsight = await mutate(
            "POST",
            "manual-insight-create-00001",
            {
              kind: "customer",
              title: "Customer insight",
              body: "Private customer claim",
              sources: [{ evidenceId, revision: 1 }],
            },
            "insights",
          );
          expect(createdInsight.status).toBe(201);
          const insight = (await createdInsight.json()).data as {
            id: string;
            version: number;
          };
          const insightId = insight.id;
          const accepted = await mutate(
            "PATCH",
            "manual-insight-accept-00001",
            { action: "accept", expectedVersion: 1 },
            "insights",
            insightId,
          );
          expect(accepted.status).toBe(200);
          const corrected = await mutate(
            "PATCH",
            "manual-evidence-correct-0001",
            {
              expectedVersion: 1,
              excerpt: "Corrected quote",
              referenceUrl: "https://example.test/review",
            },
            "evidence",
            evidenceId,
          );
          expect(corrected.status).toBe(200);
          const [staleInsight] =
            await sql`SELECT status FROM intelligence_insights WHERE workspace_id=${workspaceA} AND id=${insightId}`;
          expect(staleInsight.status).toBe("stale");
          const redacted = await mutate(
            "DELETE",
            "manual-evidence-redact-0001",
            { expectedVersion: 2 },
            "evidence",
            evidenceId,
          );
          expect(redacted.status).toBe(200);
          const revisions =
            await sql`SELECT excerpt,payload,reference_url FROM intelligence_evidence_revisions WHERE workspace_id=${workspaceA} AND evidence_id=${evidenceId}`;
          const receipts =
            await sql`SELECT r.input_digest,r.state,r.result FROM intelligence_mutation_receipts r JOIN intelligence_receipt_sources s USING(workspace_id,actor_id,operation,key) WHERE r.workspace_id=${workspaceA} AND s.evidence_id=${evidenceId}`;
          const [insightState] =
            await sql`SELECT body,status FROM intelligence_insights WHERE workspace_id=${workspaceA} AND id=${insightId}`;
          const outbox =
            await sql`SELECT id FROM intelligence_invalidation_outbox WHERE workspace_id=${workspaceA} AND evidence_id=${evidenceId} AND event_type='redacted'`;
          expect(revisions).toHaveLength(2);
          for (const revision of revisions)
            expect(revision).toMatchObject({
              excerpt: null,
              payload: null,
              reference_url: null,
            });
          expect(receipts.length).toBeGreaterThanOrEqual(3);
          for (const receipt of receipts)
            expect(receipt).toMatchObject({
              input_digest: null,
              state: "scrubbed",
              result: null,
            });
          expect(insightState).toMatchObject({ body: "", status: "redacted" });
          expect(outbox).toHaveLength(1);
        } finally {
          await sql`DROP SCHEMA ${sql(schema)} CASCADE`;
        }
      } finally {
        await sql.end();
      }
    });
  },
);
