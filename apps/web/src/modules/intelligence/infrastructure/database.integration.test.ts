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
          const billingEvents: string[] = [];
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
            billing: {
              async reserve(_tx, input) {
                billingEvents.push(`reserve:${input.jobId}`);
                return { reservationId: `test:${input.jobId}`, billable: true };
              },
              async capture(_tx, reservationId, usageReference) {
                billingEvents.push(
                  `capture:${reservationId}:${usageReference}`,
                );
              },
              async release() {},
              async reconcile() {
                return "unknown" as const;
              },
            },
            idempotencySecret: "integration-only-test-hmac-key-32-bytes",
            config: {
              metaReady: true,
              tavilyReady: false,
              analysisReady: false,
              workerReady: true,
              billingReady: true,
              privacyReady: false,
              maxCompetitors: 10,
            },
            queueJob: (tx, input) => repository.queueResearchJob(tx, input),
            appendAudit: async () => {},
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
            metaPageId: "123456789",
          });
          const firstBody = await first.json();
          expect(first.status).toBe(201);
          expect(firstBody.data.metaPageId).toBe("123456789");
          const replay = await post(workspaceA, keyA, {
            name: "Acme",
            website: "acme.example",
            metaPageId: "123456789",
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

          const secondCompetitorResponse = await post(
            workspaceA,
            "create-competitor-000003",
            { name: "Beta", metaPageId: "987654321" },
          );
          expect(secondCompetitorResponse.status).toBe(201);
          const competitorA = String(firstBody.data.id);
          const competitorB = String(
            (await secondCompetitorResponse.json()).data.id,
          );
          const researchRequest = (body: unknown, key: string) =>
            handlers.research(
              new Request(
                `https://local.test/api/intelligence/workspaces/${workspaceA}/research-jobs`,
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
              workspaceA,
            );
          const researchBody = {
            type: "competitor_ads",
            competitorIds: [competitorA],
          };
          const queued = await researchRequest(
            researchBody,
            "research-create-key-0001",
          );
          expect(queued.status).toBe(202);
          const queuedData = (await queued.json()).data;
          expect(queuedData.state).toBe("queued");
          const replayedQueue = await researchRequest(
            researchBody,
            "research-create-key-0001",
          );
          expect(replayedQueue.status).toBe(202);
          expect(billingEvents).toHaveLength(1);
          expect(billingEvents[0]).toMatch(/^reserve:/u);
          const queueConflict = await researchRequest(
            { ...researchBody, competitorIds: [competitorB] },
            "research-create-key-0001",
          );
          expect(queueConflict.status).toBe(409);
          const hmacSecret = "integration-only-test-hmac-key-32-bytes";
          const queueJob = async (
            scopeHash: string,
            generation: number,
            ids: string[],
          ) => {
            const snapshots = await db.transaction((tx) =>
              repository.researchCompetitorInputs(
                tx as unknown as AppTxExecutor,
                workspaceA,
                ids,
              ),
            );
            const jobId = randomUUID();
            await db.transaction((tx) =>
              repository.queueResearchJob(tx as unknown as AppTxExecutor, {
                id: jobId,
                workspaceId: workspaceA,
                requestedBy: "10000000-0000-4000-8000-000000000001",
                type: "competitor_ads",
                provider: "meta_ad_library",
                configRevision: "test-v1",
                scopeHash,
                snapshots: snapshots.map(({ id, version }) => ({
                  id,
                  version,
                })),
                generation,
                reservationId: randomUUID(),
              }),
            );
            return { jobId, snapshots };
          };
          const finishJob = async (
            jobId: string,
            type: string,
            results: Array<{
              target: { id: string; version: number };
              result: {
                provider: string;
                version: string;
                outcome: "succeeded" | "partial";
                observations: Array<{
                  title: string;
                  url: string;
                  excerpt: string;
                  externalId: string;
                  observedAt: null;
                }>;
              };
            }>,
          ) =>
            db.transaction(async (tx) => {
              const executor = tx as unknown as AppTxExecutor;
              const claim = await repository.claimResearchJob(
                executor,
                workspaceA,
                jobId,
              );
              if (!claim) throw new Error("test_job_claim_failed");
              return repository.finishResearchJob(executor, {
                workspaceId: workspaceA,
                jobId,
                type,
                fencingToken: claim.fencingToken,
                results,
                digestSecret: hmacSecret,
              });
            });
          const firstJob = await queueJob("scope-first", 1, [
            competitorA,
            competitorB,
          ]);
          const firstCompleted = await finishJob(
            firstJob.jobId,
            "competitor_ads",
            [
              {
                target: { id: competitorA, version: 1 },
                result: {
                  provider: "meta_ad_library",
                  version: "v1.0",
                  outcome: "succeeded",
                  observations: [
                    {
                      title: "Ad A",
                      url: "https://www.facebook.com/ads/library/?id=11",
                      excerpt: "First version",
                      externalId: "meta-ad-11",
                      observedAt: null,
                    },
                  ],
                },
              },
              {
                target: { id: competitorB, version: 1 },
                result: {
                  provider: "meta_ad_library",
                  version: "v1.0",
                  outcome: "succeeded",
                  observations: [
                    {
                      title: "Ad B",
                      url: "https://www.facebook.com/ads/library/?id=22",
                      excerpt: "Beta only",
                      externalId: "meta-ad-22",
                      observedAt: null,
                    },
                  ],
                },
              },
            ],
          );
          expect(firstCompleted).toMatchObject({
            committed: true,
            inserted: 2,
            observations: 2,
            outcome: "succeeded",
          });
          const firstEvidence =
            await sql`select id from intelligence_evidence where workspace_id=${workspaceA} and external_id='meta-ad-11'`;
          const adEvidenceId = String(firstEvidence[0].id);
          const providerInsight = await db.transaction((tx) =>
            repository.createManualInsight(
              tx as unknown as AppTxExecutor,
              workspaceA,
              {
                kind: "customer",
                title: "Provider citation",
                body: "Claim from the initial observation",
                sources: [{ evidenceId: adEvidenceId, revision: 1 }],
              },
            ),
          );
          const providerInsightId = String(providerInsight.id);
          await db.transaction((tx) =>
            repository.acceptInsight(
              tx as unknown as AppTxExecutor,
              workspaceA,
              providerInsightId,
              1,
            ),
          );
          const firstMemberships =
            await sql`select evidence_id,target_id,revision from intelligence_batch_observations where workspace_id=${workspaceA} and batch_id=(select id from intelligence_research_batches where workspace_id=${workspaceA} and job_id=${firstJob.jobId}) order by target_id`;
          expect(firstMemberships).toHaveLength(2);
          expect(
            firstMemberships.find((row) => row.evidence_id === adEvidenceId)
              ?.target_id,
          ).toBe(competitorA);
          expect(
            firstMemberships.find((row) => row.evidence_id !== adEvidenceId)
              ?.target_id,
          ).toBe(competitorB);

          const changedJob = await queueJob("scope-changed", 1, [competitorA]);
          const changed = await finishJob(changedJob.jobId, "competitor_ads", [
            {
              target: { id: competitorA, version: 1 },
              result: {
                provider: "meta_ad_library",
                version: "v1.0",
                outcome: "succeeded",
                observations: [
                  {
                    title: "Ad A",
                    url: "https://www.facebook.com/ads/library/?id=11",
                    excerpt: "Changed provider copy",
                    externalId: "meta-ad-11",
                    observedAt: null,
                  },
                ],
              },
            },
          ]);
          expect(changed.committed).toBe(true);
          const [staledByProviderUpdate] =
            await sql`select status from intelligence_insights where workspace_id=${workspaceA} and id=${providerInsightId}`;
          expect(staledByProviderUpdate.status).toBe("stale");
          const [generation] =
            await sql`select generation from intelligence_workspace_state where workspace_id=${workspaceA}`;
          const sameJob = await queueJob("scope-same", generation.generation, [
            competitorA,
          ]);
          const same = await finishJob(sameJob.jobId, "competitor_ads", [
            {
              target: { id: competitorA, version: 1 },
              result: {
                provider: "meta_ad_library",
                version: "v1.0",
                outcome: "succeeded",
                observations: [
                  {
                    title: "Ad A",
                    url: "https://www.facebook.com/ads/library/?id=11",
                    excerpt: "Changed provider copy",
                    externalId: "meta-ad-11",
                    observedAt: null,
                  },
                ],
              },
            },
          ]);
          expect(same.inserted).toBe(0);
          const revisionsForAd =
            await sql`select revision,excerpt from intelligence_evidence_revisions where workspace_id=${workspaceA} and evidence_id=${adEvidenceId} order by revision`;
          expect(revisionsForAd).toEqual([
            { revision: 1, excerpt: "First version" },
            { revision: 2, excerpt: "Changed provider copy" },
          ]);
          const batchRevisions =
            await sql`select j.scope_hash,bo.revision from intelligence_batch_observations bo join intelligence_research_batches b on b.workspace_id=bo.workspace_id and b.id=bo.batch_id join intelligence_research_jobs j on j.workspace_id=b.workspace_id and j.id=b.job_id where bo.workspace_id=${workspaceA} and bo.evidence_id=${adEvidenceId} order by j.queued_at,j.id`;
          expect(
            Object.fromEntries(
              batchRevisions.map((row) => [
                row.scope_hash,
                Number(row.revision),
              ]),
            ),
          ).toEqual({ "scope-first": 1, "scope-changed": 2, "scope-same": 2 });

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
