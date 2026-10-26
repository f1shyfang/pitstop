import { randomUUID } from "node:crypto";
import { readFile } from "node:fs/promises";
import { resolve } from "node:path";
import { drizzle } from "drizzle-orm/postgres-js";
import postgres from "postgres";
import { describe, expect, it } from "vitest";
import { createResearchWorker } from "../application/research-worker";
import { serviceCapabilityForCli } from "@/lib/jobs/service";
import type { AppTx } from "@/lib/db";
import type { BillingTransaction } from "@/modules/billing/application/credit-ledger";
import { resolveIntelligenceResearchBillingEvidence } from "./research-billing-evidence";
import { researchProviderConfigRevision } from "./provider-config";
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
            resolve(process.cwd(), "drizzle/0004_intelligence.sql"),
            "utf8",
          );
          await sql.unsafe(migration);
          const db = drizzle(sql);
          const billingEvents: string[] = [];
          let billableDecision = true;
          let researchConfigRevision = "1";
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
            researchConfigRevision: () => researchConfigRevision,
            billing: {
              async reserve(_tx, input) {
                billingEvents.push(`reserve:${input.jobId}`);
                return {
                  reservationId: `test:${input.jobId}`,
                  billable: billableDecision,
                };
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
          const semanticReplay = await researchRequest(
            researchBody,
            "research-create-key-0002",
          );
          expect(semanticReplay.status).toBe(202);
          const semanticReplayBody = await semanticReplay.json();
          expect(semanticReplayBody.data.id).toBe(queuedData.id);
          expect(billingEvents).toHaveLength(1);
          const queueConflict = await researchRequest(
            { ...researchBody, competitorIds: [competitorB] },
            "research-create-key-0001",
          );
          expect(queueConflict.status).toBe(409);
          const reservationCountBeforeNonbillable = billingEvents.length;
          billableDecision = false;
          const nonbillable = await researchRequest(
            { type: "competitor_ads", competitorIds: [competitorB] },
            "research-nonbillable-key-0001",
          );
          expect(nonbillable.status).toBe(503);
          expect(billingEvents).toHaveLength(
            reservationCountBeforeNonbillable + 1,
          );
          expect(
            await sql`select id from intelligence_research_jobs where workspace_id=${workspaceA} and input_refs @> ${JSON.stringify([{ id: competitorB }])}::jsonb`,
          ).toHaveLength(0);
          billableDecision = true;
          const acceptedResearchClaim = await db.transaction((tx) =>
            repository.claimResearchJob(
              tx as unknown as AppTxExecutor,
              workspaceA,
              String(queuedData.id),
              "1",
            ),
          );
          expect(acceptedResearchClaim).toBeTruthy();
          await db.transaction((tx) =>
            repository.finishResearchJob(tx as unknown as AppTxExecutor, {
              workspaceId: workspaceA,
              jobId: String(queuedData.id),
              type: "competitor_ads",
              fencingToken: acceptedResearchClaim?.fencingToken ?? "",
              results: [
                {
                  target: { id: competitorA, version: 1 },
                  result: {
                    provider: "meta_ad_library",
                    version: "v1.0",
                    outcome: "succeeded",
                    observations: [
                      {
                        title: "Research acceptance source",
                        url: "https://www.facebook.com/ads/library/?id=777",
                        excerpt:
                          "Source must be associated with both accepted keys.",
                        externalId: "meta-accept-777",
                        observedAt: null,
                      },
                    ],
                  },
                },
              ],
              digestSecret: "integration-only-test-hmac-key-32-bytes",
              currentConfigRevision: "1",
            }),
          );
          const [researchEvidence] =
            await sql`select id from intelligence_evidence where workspace_id=${workspaceA} and external_id='meta-accept-777'`;
          const researchReceiptAssociations =
            await sql`select key from intelligence_receipt_sources where workspace_id=${workspaceA} and operation='research.create' and evidence_id=${researchEvidence.id} order by key`;
          expect(researchReceiptAssociations.map((row) => row.key)).toEqual([
            "research-create-key-0001",
            "research-create-key-0002",
          ]);
          const gammaResponse = await post(workspaceA, "create-gamma-000001", {
            name: "Gamma",
            metaPageId: "1234567890",
          });
          const competitorGamma = String((await gammaResponse.json()).data.id);
          const oldConfigRequest = await researchRequest(
            { type: "competitor_ads", competitorIds: [competitorGamma] },
            "research-config-old-0001",
          );
          const oldConfigJob = (await oldConfigRequest.json()).data;
          const oldConfigClaim = await db.transaction((tx) =>
            repository.claimResearchJob(
              tx as unknown as AppTxExecutor,
              workspaceA,
              oldConfigJob.id,
              "1",
            ),
          );
          expect(oldConfigClaim).toBeTruthy();
          researchConfigRevision = "2";
          const replacementRequest = await researchRequest(
            { type: "competitor_ads", competitorIds: [competitorGamma] },
            "research-config-new-0001",
          );
          expect(replacementRequest.status).toBe(202);
          const replacementJob = (await replacementRequest.json()).data;
          expect(replacementJob.id).not.toBe(oldConfigJob.id);
          const replacedConfigRows = await sql`
            select id,state,fencing_token,lease_until,billing_state
            from intelligence_research_jobs where workspace_id=${workspaceA}
              and id in (${oldConfigJob.id},${replacementJob.id}) order by id
          `;
          expect(replacedConfigRows).toContainEqual(
            expect.objectContaining({
              id: oldConfigJob.id,
              state: "cancelled",
              fencing_token: null,
              lease_until: null,
              billing_state: "unknown",
            }),
          );
          researchConfigRevision = "1";
          const deltaResponse = await post(workspaceA, "create-delta-000001", {
            name: "Delta",
            metaPageId: "2234567890",
          });
          const competitorDelta = String((await deltaResponse.json()).data.id);
          const expiredQueuedResponse = await researchRequest(
            { type: "competitor_ads", competitorIds: [competitorDelta] },
            "research-expired-queued-0001",
          );
          const expiredQueuedJob = (await expiredQueuedResponse.json()).data;
          await sql`update intelligence_research_jobs set queued_at=now()-interval '6 minutes' where workspace_id=${workspaceA} and id=${expiredQueuedJob.id}`;
          const reservationsBeforeQueuedReplacement = billingEvents.filter(
            (event) => event.startsWith("reserve:"),
          ).length;
          const freshQueuedResponse = await researchRequest(
            { type: "competitor_ads", competitorIds: [competitorDelta] },
            "research-fresh-after-queued-expiry-0001",
          );
          const freshQueuedJob = (await freshQueuedResponse.json()).data;
          expect(freshQueuedResponse.status).toBe(202);
          expect(freshQueuedJob.id).not.toBe(expiredQueuedJob.id);
          expect(
            billingEvents.filter((event) => event.startsWith("reserve:")),
          ).toHaveLength(reservationsBeforeQueuedReplacement + 1);
          await expect(
            sql`select state,safe_reason from intelligence_research_jobs where workspace_id=${workspaceA} and id=${expiredQueuedJob.id}`,
          ).resolves.toContainEqual({
            state: "failed",
            safe_reason: "queue_expired",
          });

          const epsilonResponse = await post(
            workspaceA,
            "create-epsilon-000001",
            { name: "Epsilon", metaPageId: "3234567890" },
          );
          const competitorEpsilon = String(
            (await epsilonResponse.json()).data.id,
          );
          const expiredRunningResponse = await researchRequest(
            { type: "competitor_ads", competitorIds: [competitorEpsilon] },
            "research-expired-running-0001",
          );
          const expiredRunningJob = (await expiredRunningResponse.json()).data;
          const expiredRunningClaim = await db.transaction((tx) =>
            repository.claimResearchJob(
              tx as unknown as AppTxExecutor,
              workspaceA,
              expiredRunningJob.id,
              "1",
            ),
          );
          expect(expiredRunningClaim).toBeTruthy();
          await sql`update intelligence_research_jobs set lease_until=now()-interval '1 minute' where workspace_id=${workspaceA} and id=${expiredRunningJob.id}`;
          const reservationsBeforeRunningReplacement = billingEvents.filter(
            (event) => event.startsWith("reserve:"),
          ).length;
          const freshRunningResponse = await researchRequest(
            { type: "competitor_ads", competitorIds: [competitorEpsilon] },
            "research-fresh-after-running-expiry-0001",
          );
          const freshRunningJob = (await freshRunningResponse.json()).data;
          expect(freshRunningResponse.status).toBe(202);
          expect(freshRunningJob.id).not.toBe(expiredRunningJob.id);
          expect(
            billingEvents.filter((event) => event.startsWith("reserve:")),
          ).toHaveLength(reservationsBeforeRunningReplacement + 1);
          await expect(
            sql`select state,safe_reason from intelligence_research_jobs where workspace_id=${workspaceA} and id=${expiredRunningJob.id}`,
          ).resolves.toContainEqual({
            state: "failed",
            safe_reason: "interrupted",
          });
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

          const capturedReservations: string[] = [];
          const raceWorker = createResearchWorker({
            billing: {
              async reserve() {
                return { reservationId: "race-reservation", billable: true };
              },
              async capture(_tx, reservationId) {
                capturedReservations.push(reservationId);
              },
              async release() {},
              async reconcile() {
                return "unknown" as const;
              },
            },
            consumers: {
              async deliver() {
                return { receiptId: "test", appliedGeneration: 1 };
              },
            },
            providerPorts: {
              async discover() {
                return { results: [], verifiedUsageReferences: [] };
              },
            },
          });
          const staleResult = (targetId: string, version: number) => ({
            result: {
              provider: "meta_ad_library",
              version: "v1.0",
              outcome: "succeeded" as const,
              observations: [
                {
                  title: "stale result",
                  url: `https://www.facebook.com/ads/library/?id=${targetId.slice(-4)}`,
                  excerpt: "Must not be persisted",
                  externalId: `stale-${targetId}`,
                  observedAt: null,
                },
              ],
            },
            target: { id: targetId, version },
          });
          const claimRace = async (
            scope: string,
            targetId: string,
            generationValue = generation.generation,
          ) => {
            const queuedJob = await queueJob(scope, generationValue, [
              targetId,
            ]);
            const claim = await db.transaction((tx) =>
              repository.claimResearchJob(
                tx as unknown as AppTxExecutor,
                workspaceA,
                queuedJob.jobId,
                "test-v1",
              ),
            );
            if (!claim) throw new Error("race_claim_failed");
            return { ...queuedJob, claim };
          };
          const editRace = await claimRace("scope-edit-race", competitorB);
          await db.transaction((tx) =>
            repository.patchCompetitor(
              tx as unknown as AppTxExecutor,
              workspaceA,
              competitorB,
              1,
              { name: "Beta edited after claim" },
            ),
          );
          const editCompletion = await db.transaction((tx) =>
            raceWorker.captureAndCommit({
              tx: tx as unknown as AppTxExecutor,
              reservationId: editRace.claim.reservationId ?? "race-reservation",
              usageReferences: ["verified-test-usage"],
              isCommitted: (saved) => saved.committed,
              commit: () =>
                repository.finishResearchJob(tx as unknown as AppTxExecutor, {
                  workspaceId: workspaceA,
                  jobId: editRace.jobId,
                  type: "competitor_ads",
                  fencingToken: editRace.claim.fencingToken,
                  results: [staleResult(competitorB, 1)],
                  digestSecret: hmacSecret,
                  currentConfigRevision: "test-v1",
                }),
            }),
          );
          expect(editCompletion.committed).toBe(false);
          expect(capturedReservations).toEqual([]);
          const editBatches =
            await sql`select id from intelligence_research_batches where workspace_id=${workspaceA} and job_id=${editRace.jobId}`;
          expect(editBatches).toHaveLength(0);

          const configBeforeClaim = await queueJob(
            "scope-config-before",
            generation.generation,
            [competitorB],
          );
          const rejectedClaim = await db.transaction((tx) =>
            repository.claimResearchJob(
              tx as unknown as AppTxExecutor,
              workspaceA,
              configBeforeClaim.jobId,
              "changed-config",
            ),
          );
          expect(rejectedClaim).toBeNull();
          const configAfterClaim = await queueJob(
            "scope-config-after",
            generation.generation,
            [competitorB],
          );
          const configClaim = await db.transaction((tx) =>
            repository.claimResearchJob(
              tx as unknown as AppTxExecutor,
              workspaceA,
              configAfterClaim.jobId,
              "test-v1",
            ),
          );
          expect(configClaim).toBeTruthy();
          const configCompletion = await db.transaction((tx) =>
            raceWorker.captureAndCommit({
              tx: tx as unknown as AppTxExecutor,
              reservationId: configClaim?.reservationId ?? "race-reservation",
              usageReferences: ["verified-test-usage"],
              isCommitted: (saved) => saved.committed,
              commit: () =>
                repository.finishResearchJob(tx as unknown as AppTxExecutor, {
                  workspaceId: workspaceA,
                  jobId: configAfterClaim.jobId,
                  type: "competitor_ads",
                  fencingToken: configClaim?.fencingToken ?? "",
                  results: [staleResult(competitorB, 2)],
                  digestSecret: hmacSecret,
                  currentConfigRevision: "changed-config",
                }),
            }),
          );
          expect(configCompletion.committed).toBe(false);
          expect(capturedReservations).toEqual([]);

          const [radarGeneration] =
            await sql`select generation from intelligence_workspace_state where workspace_id=${workspaceA}`;
          const overlapJob = await queueJob(
            "scope-radar-overlap",
            radarGeneration.generation,
            [competitorA, competitorB],
          );
          const overlapResults = [
            {
              target: { id: competitorA, version: 1 },
              result: {
                provider: "meta_ad_library",
                version: "v1.0",
                outcome: "succeeded" as const,
                observations: [
                  {
                    title: "A current",
                    url: "https://www.facebook.com/ads/library/?id=811",
                    excerpt: "A source",
                    externalId: "radar-a-811",
                    observedAt: null,
                  },
                ],
              },
            },
            {
              target: { id: competitorB, version: 2 },
              result: {
                provider: "meta_ad_library",
                version: "v1.0",
                outcome: "succeeded" as const,
                observations: [
                  {
                    title: "B earlier capture",
                    url: "https://www.facebook.com/ads/library/?id=822",
                    excerpt: "Earlier revision",
                    externalId: "radar-b-822",
                    observedAt: null,
                  },
                ],
              },
            },
            {
              target: { id: competitorB, version: 2 },
              result: {
                provider: "meta_ad_library",
                version: "v1.0",
                outcome: "succeeded" as const,
                observations: [
                  {
                    title: "B later capture",
                    url: "https://www.facebook.com/ads/library/?id=822",
                    excerpt: "Later revision",
                    externalId: "radar-b-822",
                    observedAt: null,
                  },
                ],
              },
            },
          ];
          const overlapCompleted = await db.transaction(async (tx) => {
            const executor = tx as unknown as AppTxExecutor;
            const claim = await repository.claimResearchJob(
              executor,
              workspaceA,
              overlapJob.jobId,
              "test-v1",
            );
            if (!claim) throw new Error("overlap_claim_failed");
            return repository.finishResearchJob(executor, {
              workspaceId: workspaceA,
              jobId: overlapJob.jobId,
              type: "competitor_ads",
              fencingToken: claim.fencingToken,
              results: overlapResults,
              digestSecret: hmacSecret,
              currentConfigRevision: "test-v1",
            });
          });
          expect(overlapCompleted.committed).toBe(true);
          const [overlapProof] = await sql`
            select generation,committed_generation,outcome
            from intelligence_research_settlement_evidence
            where workspace_id=${workspaceA} and job_id=${overlapJob.jobId}
          `;
          const [afterOverlapGeneration] =
            await sql`select generation from intelligence_workspace_state where workspace_id=${workspaceA}`;
          expect(overlapProof).toMatchObject({
            generation: radarGeneration.generation,
            committed_generation: afterOverlapGeneration.generation,
            outcome: "unknown",
          });
          expect(overlapProof.committed_generation).toBeGreaterThan(
            overlapProof.generation,
          );

          // A changed Tavily result creates a new workspace generation in the
          // same transaction. The proof must retain both dispatch and commit
          // generations so the Billing resolver can validate this exact batch.
          const tavilyConfig = researchProviderConfigRevision("customer_sources");
          const queueTavilyJob = async (scopeHash: string) => {
            const [state] = await sql`
              select generation from intelligence_workspace_state
              where workspace_id=${workspaceA}
            `;
            const jobId = randomUUID();
            const reservationId = randomUUID();
            await db.transaction((tx) =>
              repository.queueResearchJob(tx as unknown as AppTxExecutor, {
                id: jobId,
                workspaceId: workspaceA,
                requestedBy: "10000000-0000-4000-8000-000000000001",
                type: "customer_sources",
                provider: "tavily",
                configRevision: tavilyConfig,
                scopeHash,
                snapshots: [],
                generation: state.generation,
                reservationId,
                query: "Acme customer feedback",
              }),
            );
            return { jobId, reservationId, generation: state.generation };
          };
          const finishTavilyJob = async (
            job: Awaited<ReturnType<typeof queueTavilyJob>>,
            excerpt: string,
          ) =>
            db.transaction(async (tx) => {
              const executor = tx as unknown as AppTxExecutor;
              const claim = await repository.claimResearchJob(
                executor,
                workspaceA,
                job.jobId,
                tavilyConfig,
              );
              if (!claim) throw new Error("tavily_test_job_claim_failed");
              return repository.finishResearchJob(executor, {
                workspaceId: workspaceA,
                jobId: job.jobId,
                type: "customer_sources",
                fencingToken: claim.fencingToken,
                results: [{
                  result: {
                    provider: "tavily",
                    version: "search",
                    requestId: "synthetic-tavily-response",
                    billingUsageReference: "synthetic-tavily-response",
                    billingUsageUnits: "1",
                    outcome: "succeeded",
                    observations: [{
                      title: "Synthetic source",
                      url: "https://example.test/research",
                      excerpt,
                      externalId: "synthetic-tavily-repeat",
                      observedAt: null,
                    }],
                  },
                }],
                digestSecret: hmacSecret,
                currentConfigRevision: tavilyConfig,
              });
            });
          const firstTavilyJob = await queueTavilyJob("tavily-source-first");
          await finishTavilyJob(firstTavilyJob, "Original synthetic excerpt");
          const changedTavilyJob = await queueTavilyJob("tavily-source-changed");
          const changedTavilyCompletion = await finishTavilyJob(
            changedTavilyJob,
            "Changed synthetic excerpt",
          );
          expect(changedTavilyCompletion.committed).toBe(true);
          const [changedTavilyProof] = await sql`
            select generation,committed_generation,provider_units,outcome
            from intelligence_research_settlement_evidence
            where workspace_id=${workspaceA} and job_id=${changedTavilyJob.jobId}
          `;
          expect(changedTavilyProof).toMatchObject({
            generation: changedTavilyJob.generation,
            provider_units: "1",
            outcome: "billable",
          });
          expect(changedTavilyProof.committed_generation).toBeGreaterThan(
            changedTavilyProof.generation,
          );
          const resolvedChangedProof = await db.transaction((tx) =>
            resolveIntelligenceResearchBillingEvidence(
              tx as unknown as AppTx & BillingTransaction,
              {
                reservationId: changedTavilyJob.reservationId,
                intent: "capture",
              },
              serviceCapabilityForCli("intelligence.jobs.run"),
            ),
          );
          expect(resolvedChangedProof).toMatchObject({
            operationId: changedTavilyJob.reservationId,
            outcome: "billable",
            units: "1",
            providerRequestId: "synthetic-tavily-response",
          });

          const radarBeforeArchive = await db.transaction((tx) =>
            repository.radarSnapshot(
              tx as unknown as AppTxExecutor,
              workspaceA,
              true,
            ),
          );
          expect(radarBeforeArchive.activeCompetitorCount).toBe(5);
          expect(
            radarBeforeArchive.observations.some(
              (row) => row.excerpt === "Earlier revision" && row.stale === true,
            ),
          ).toBe(true);

          const [latestGeneration] =
            await sql`select generation from intelligence_workspace_state where workspace_id=${workspaceA}`;
          const archiveRace = await claimRace(
            "scope-archive-race",
            competitorA,
            latestGeneration.generation,
          );
          await db.transaction((tx) =>
            repository.archiveCompetitor(
              tx as unknown as AppTxExecutor,
              workspaceA,
              competitorA,
              1,
            ),
          );
          const archiveCompletion = await db.transaction((tx) =>
            raceWorker.captureAndCommit({
              tx: tx as unknown as AppTxExecutor,
              reservationId:
                archiveRace.claim.reservationId ?? "race-reservation",
              usageReferences: ["verified-test-usage"],
              isCommitted: (saved) => saved.committed,
              commit: () =>
                repository.finishResearchJob(tx as unknown as AppTxExecutor, {
                  workspaceId: workspaceA,
                  jobId: archiveRace.jobId,
                  type: "competitor_ads",
                  fencingToken: archiveRace.claim.fencingToken,
                  results: [staleResult(competitorA, 1)],
                  digestSecret: hmacSecret,
                  currentConfigRevision: "test-v1",
                }),
            }),
          );
          expect(archiveCompletion.committed).toBe(false);
          expect(capturedReservations).toEqual([]);
          expect(
            await sql`select id from intelligence_research_batches where workspace_id=${workspaceA} and job_id=${archiveRace.jobId}`,
          ).toHaveLength(0);
          const radarAfterArchive = await db.transaction((tx) =>
            repository.radarSnapshot(
              tx as unknown as AppTxExecutor,
              workspaceA,
              true,
            ),
          );
          expect(radarAfterArchive.activeCompetitorCount).toBe(4);
          expect(
            radarAfterArchive.observations.every(
              (row) => row.competitor_id === competitorB,
            ),
          ).toBe(true);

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

          await db.transaction((tx) =>
            repository.scrubEvidence(
              tx as unknown as AppTxExecutor,
              workspaceA,
              String(researchEvidence.id),
            ),
          );
          const scrubbedResearchReceipts =
            await sql`select r.key,r.state,r.result,r.input_digest from intelligence_mutation_receipts r join intelligence_receipt_sources s using(workspace_id,actor_id,operation,key) where r.workspace_id=${workspaceA} and r.operation='research.create' and s.evidence_id=${researchEvidence.id} order by r.key`;
          expect(scrubbedResearchReceipts).toHaveLength(2);
          for (const receipt of scrubbedResearchReceipts)
            expect(receipt).toMatchObject({
              state: "scrubbed",
              result: null,
              input_digest: null,
            });
          expect(
            (await researchRequest(researchBody, "research-create-key-0001"))
              .status,
          ).toBe(409);
          expect(
            (
              await researchRequest(
                { type: "competitor_ads", competitorIds: [competitorB] },
                "research-create-key-0002",
              )
            ).status,
          ).toBe(409);

          const expiredCommittedKey = "expired-committed-key-0001";
          const expiredScrubbedKey = "expired-scrubbed-key-00001";
          await sql`
            INSERT INTO intelligence_mutation_receipts(workspace_id,actor_id,operation,key,input_digest,state,result,expires_at)
            VALUES
              (${workspaceA},'10000000-0000-4000-8000-000000000001','competitor.create',${expiredCommittedKey},'old-digest','committed',${JSON.stringify({ id: researchEvidence.id })}::jsonb,now()-interval '1 minute'),
              (${workspaceA},'10000000-0000-4000-8000-000000000001','competitor.create',${expiredScrubbedKey},NULL,'scrubbed',NULL,now()-interval '1 minute')
          `;
          await sql`
            INSERT INTO intelligence_receipt_sources(workspace_id,actor_id,operation,key,evidence_id)
            VALUES
              (${workspaceA},'10000000-0000-4000-8000-000000000001','competitor.create',${expiredCommittedKey},${researchEvidence.id}),
              (${workspaceA},'10000000-0000-4000-8000-000000000001','competitor.create',${expiredScrubbedKey},${researchEvidence.id})
          `;
          const expiredCommittedReuse = await post(
            workspaceA,
            expiredCommittedKey,
            {
              name: "Reused committed receipt key",
            },
          );
          const expiredScrubbedReuse = await post(
            workspaceA,
            expiredScrubbedKey,
            {
              name: "Reused scrubbed receipt key",
            },
          );
          expect(expiredCommittedReuse.status).toBe(201);
          expect(expiredScrubbedReuse.status).toBe(201);
          const oldAssociations =
            await sql`select key from intelligence_receipt_sources where workspace_id=${workspaceA} and key in (${expiredCommittedKey},${expiredScrubbedKey})`;
          expect(oldAssociations).toHaveLength(0);
        } finally {
          await sql`DROP SCHEMA ${sql(schema)} CASCADE`;
        }
      } finally {
        await sql.end();
      }
    });
  },
);
