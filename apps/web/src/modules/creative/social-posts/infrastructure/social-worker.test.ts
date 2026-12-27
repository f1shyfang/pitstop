import { randomUUID } from "node:crypto";
import { fileURLToPath } from "node:url";
import { drizzle } from "drizzle-orm/postgres-js";
import { migrate } from "drizzle-orm/postgres-js/migrator";
import postgres from "postgres";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import type { Actor } from "@/lib/auth/actor";
import type { AppDb } from "@/lib/db";
import * as schema from "@/lib/db/schema";
import { serviceCapabilityForCli } from "@/lib/jobs/service";
import { socialIdentity } from "@/modules/identity/application/social-access";
import type {
  SocialAccess,
  SocialOperationBinding,
} from "../application/ports";
import { hash } from "../domain/context";
import { type Preparation, SocialPostError } from "../domain/contracts";
import { createSocialTextRunner, socialTextKey } from "../domain/operations";
import { context, contextInput, live } from "../testing/fixtures";
import type { ModelOutcome } from "./ai";
import { socialHealth } from "./readiness";
import { purgeSocialPartials } from "./social-cleanup";
import { createSocialReceipts } from "./social-receipts";
import { createSocialWorker } from "./social-worker";
import {
  loadOperationSource,
  type PreparationInput,
  saveBrief,
  saveOperationSource,
  savePreparation,
} from "./source-repository";

vi.mock("./social-cleanup", () => ({
  purgeSocialPartials: vi.fn(async () => 0),
}));

const deploymentId = randomUUID();
const url = process.env.TEST_DATABASE_URL_UNPOOLED;
const manifest = {
  version: "models-1",
  generationId: "fixture/generator",
  generationServedId: "fixture/generator",
  checkerId: "fixture/checker",
  checkerServedId: "fixture/checker",
  embeddingId: "",
  dimensions: 0,
  inputBudgetVersion: "fixture",
  contextWindow: 32000,
  framingTokenReserve: 64,
};
const receipts = createSocialReceipts({
  manifest,
  stagePlanVersion: "social-text-v1",
  settlementPolicyVersion: "settlement",
});
beforeEach(() => {
  vi.stubEnv("INTERNAL_JOB_SCOPES", "creative.jobs.run");
  vi.stubEnv("INTERNAL_JOB_TOKEN", "fixture".repeat(6));
  vi.stubEnv("SOCIAL_DEPLOYMENT_ID", deploymentId);
  vi.stubEnv("SOCIAL_SETTLEMENT_POLICY_VERSION", "settlement");
  vi.stubEnv("SOCIAL_POLICY_VERSION", "policy-1");
  vi.stubEnv("SOCIAL_HEALTH_MAX_AGE_SECONDS", "60");
});
afterEach(() => vi.unstubAllEnvs());

it("does not open a database for an invalid service scope", async () => {
  const service = serviceCapabilityForCli("creative.jobs.run");
  const transaction = vi.fn();
  vi.stubEnv("INTERNAL_JOB_SCOPES", "brand.jobs.run");
  await expect(
    createSocialWorker({ transaction }, vi.fn())(service),
  ).rejects.toThrow();
  expect(transaction).not.toHaveBeenCalled();
});
it("maintains cleanup during rollout stop", async () => {
  const service = serviceCapabilityForCli("creative.jobs.run");
  vi.stubEnv("SOCIAL_DEPLOYMENT_ID", undefined);
  const tx = { execute: vi.fn().mockResolvedValue([{ installed: true }]) };
  const transaction = vi.fn(async (run) => run(tx));
  await expect(
    createSocialWorker({ transaction }, vi.fn())(service, 4),
  ).resolves.toEqual({ claimed: 0, completed: 0 });
  expect(purgeSocialPartials).toHaveBeenCalledWith(tx, service, 4);
});

it("leaves the shared Creative runner available before migration 0060", async () => {
  const service = serviceCapabilityForCli("creative.jobs.run");
  vi.stubEnv("SOCIAL_DEPLOYMENT_ID", undefined);
  const tx = { execute: vi.fn().mockResolvedValue([{ installed: false }]) };
  const transaction = vi.fn(async (run) => run(tx));
  vi.mocked(purgeSocialPartials).mockClear();
  await expect(
    createSocialWorker({ transaction }, vi.fn())(service),
  ).resolves.toEqual({ claimed: 0, completed: 0 });
  expect(purgeSocialPartials).not.toHaveBeenCalled();
});

async function seed(
  db: AppDb,
  client: ReturnType<typeof postgres>,
  topic: string,
  platform: "x" | "linkedin" = "x",
  stopOlderRag = false,
) {
  const workspaceId = randomUUID(),
    actorId = randomUUID();
  const membershipId = randomUUID(),
    clerkUserId = randomUUID(),
    datasetWorkspaceId = randomUUID(),
    profileId = randomUUID();
  const id = { workspaceId, actorId, operationId: randomUUID() };
  const actor = {
    userId: actorId,
    clerkUserId,
    sessionId: "quote-only",
  } as Actor;
  const access: SocialAccess = {
    workspaceId,
    actor,
    bindingVersion: 1,
    membershipVersion: 1,
    datasetWorkspaceId,
    permission: "generate",
  };
  const {
    id: briefId,
    revision,
    workspaceId: _old,
    headVersion,
    ...fields
  } = contextInput().brief;
  fields.topic = topic;
  fields.platform = platform;
  const {
    confirmedAt: _at,
    generationAdmissionUntil: _until,
    examples: _examples,
    ...input
  } = contextInput();
  await client.begin(async (tx) => {
    await tx`INSERT INTO users(id,clerk_user_id) VALUES(${actorId},${clerkUserId})`;
    await tx`INSERT INTO identity_workspaces(id,owner_user_id,name) VALUES(${workspaceId},${actorId},'test')`;
    await tx`INSERT INTO identity_memberships(id,workspace_id,user_id) VALUES(${membershipId},${workspaceId},${actorId})`;
    await tx`INSERT INTO dataset_workspaces(id,name) VALUES(${datasetWorkspaceId},'fixture')`;
    await tx`INSERT INTO dataset_memberships(workspace_id,user_id,role) VALUES(${datasetWorkspaceId},${clerkUserId},'consumer')`;
    await tx`INSERT INTO identity_dataset_bindings(workspace_id,dataset_workspace_id,approved_by) VALUES(${workspaceId},${datasetWorkspaceId},${actorId})`;
    await tx`INSERT INTO creative_social_permissions(workspace_id,actor_id,clerk_user_id,can_generate,can_read) VALUES(${workspaceId},${actorId},${clerkUserId},true,true)`;
    await tx`INSERT INTO brand_profiles(id,workspace_id) VALUES(${profileId},${workspaceId})`;
    await tx`INSERT INTO brand_social_defaults(workspace_id,profile_id,approved_by,platform,modes,rule_policy_version,mandatory_rule_ids,version)
 VALUES(${workspaceId},${profileId},${actorId},${platform},ARRAY['brand_only'],'v1',ARRAY[]::text[],1)`;
    await tx`INSERT INTO creative_social_rollouts(workspace_id,deployment_id,brand_only,rag,approved_by,approved_at)
 VALUES(${workspaceId},${deploymentId},true,${stopOlderRag},${actorId},now())`;
  });
  await db.transaction(async (tx) => {
    await saveBrief(tx, id, {
      briefId,
      revision,
      expectedHeadVersion: 0,
      fields,
    });
  });
  const modes = stopOlderRag
    ? (["rag", "brand_only"] as const)
    : (["brand_only"] as const);
  for (const mode of modes) {
    const operationId = mode === "rag" ? randomUUID() : id.operationId;
    const prep: PreparationInput = {
      ...input,
      id: operationId,
      mode,
      candidates: [],
      bindingVersion: "1",
      brief: { workspaceId, id: briefId, revision, headVersion, ...fields },
    };
    const work = { purpose: "prepare" as const };
    const {
      actor: _actor,
      workspaceId: _workspace,
      ...request
    } = socialTextKey(access, operationId, prep, work, manifest);
    const binding: SocialOperationBinding = {
      ...id,
      operationId,
      inputHash: request.inputHash,
      requestHash: hash("billing"),
      quoteId: randomUUID(),
      contextId: operationId,
      briefRevision: revision,
      briefHeadVersion: 1,
      bindingVersion: 1,
      mode,
      platform,
      subject: fields.subject,
      modelManifestVersion: manifest.version,
      stagePlanVersion: prep.stagePlanVersion,
      policyVersion: prep.policyVersion,
      purpose: "prepare",
      use: "generation",
      target: null,
    };
    await db.transaction(async (tx) => {
      await savePreparation(tx, id, prep);
      await saveOperationSource(tx, access, binding, work);
    });
    const reservationId = randomUUID();
    await client`UPDATE creative_social_operation_bindings SET reservation_id=${reservationId} WHERE workspace_id=${workspaceId} AND operation_id=${operationId}`;
    const state = {
      id: operationId,
      phase: "queued",
      version: 1,
      purpose: "prepare",
      lease: "",
      deadline: Date.now() + (mode === "rag" ? 300000 : 600000),
      checks: {},
      admitted: [],
    };
    await client`INSERT INTO creative_social_text_operations(workspace_id,actor_id,operation_id,reservation_id,request,state)
 VALUES(${workspaceId},${actorId},${operationId},${reservationId},${JSON.stringify(request)},${JSON.stringify(state)})`;
  }
  if (stopOlderRag)
    await client`UPDATE creative_social_rollouts SET rag=false WHERE workspace_id=${workspaceId}`;
  return workspaceId;
}

it.runIf(url && new URL(url).pathname === "/test_social_w")(
  "drains active modes despite a stopped RAG queue and broken platform, rejecting revocation and fencing uncertainty",
  async () => {
    const target = new URL(url ?? "");
    if (
      target.hostname !== "127.0.0.1" ||
      target.search ||
      target.hash ||
      target.pathname !== "/test_social_w"
    )
      throw new Error("Use isolated local test_social_w");
    const control = postgres(target.href, { max: 1, prepare: false });
    const name = `test_social_worker_${randomUUID().replaceAll("-", "")}`;
    try {
      await control`CREATE DATABASE ${control(name)} TEMPLATE template0`;
      target.pathname = `/${name}`;
      try {
        const connect = () =>
          postgres(target.href, { max: 6, prepare: false, onnotice: () => {} });
        const session = connect();
        let workspaceId: string, unavailable: string;
        try {
          const db = drizzle(session, { schema });
          await migrate(db, {
            migrationsFolder: fileURLToPath(
              new URL("../../../../../drizzle/", import.meta.url),
            ),
          });
          unavailable = await seed(db, session, "offline", "linkedin");
          workspaceId = await seed(db, session, "one", "x", true);
        } finally {
          await session.end();
        }
        const client = connect();
        try {
          const db = drizzle(client, { schema });
          const service = serviceCapabilityForCli("creative.jobs.run");
          const sent: string[] = [];
          const prepare = async ({
            brief,
          }: {
            brief: { topic: string };
          }): Promise<ModelOutcome<Preparation>> => {
            sent.push(brief.topic);
            if (brief.topic === "unknown")
              return { status: "provider_unknown" };
            return {
              status: "response",
              observation: {
                modelId: manifest.checkerId,
                servedModelId: manifest.checkerServedId,
                responseId: randomUUID(),
                inputTokens: 10,
                outputTokens: 10,
              },
              value: {
                conflictsCompleted: true,
                conflicts: [],
                relevanceCompleted: true,
                relevance: [],
              },
            };
          };
          const model = {
            manifest,
            available: () => true,
            prepare,
            preflight: {
              prepare: (input: Parameters<typeof prepare>[0]) => () =>
                prepare(input),
              validate: vi.fn(),
              generate: vi.fn(),
            },
            validate: vi.fn(),
            embedQuery: vi.fn(),
            generate: vi.fn(),
          };
          const start = () =>
            createSocialWorker(db, (capability, platform) => {
              if (platform === "linkedin")
                throw new Error("LinkedIn policy unavailable");
              return {
                model,
                settlement: { finish: vi.fn() },
                runner: createSocialTextRunner({
                  db,
                  receipts,
                  model,
                  authorize: async (tx, id) => {
                    await socialIdentity.authorizeDispatch(tx, capability, id);
                    const source = await loadOperationSource(tx, id, true);
                    return {
                      ...source,
                      live: live(context({ brief: source.context.brief })),
                    };
                  },
                  billing: {
                    reserve: vi.fn(),
                    lookup: async (tx, id) => {
                      const { binding } = await loadOperationSource(tx, id);
                      return {
                        reservationId: binding.reservationId ?? "",
                        state: "held",
                      };
                    },
                  },
                }),
              };
            });
          // Put a denied job first in the same platform and workspace.
          // Discovery must supply a spare even when the claim limit is one.
          await client`UPDATE creative_social_rollouts SET rag=true WHERE workspace_id=${workspaceId}`;
          const [older] =
            await client`SELECT operation_id FROM creative_social_operation_bindings WHERE workspace_id=${workspaceId} AND mode='rag'`;
          const denied = vi.fn();
          const runStep = vi
            .fn()
            .mockImplementation(
              async ({ operationId }: { operationId: string }) => {
                if (operationId === older.operation_id) {
                  denied();
                  throw new SocialPostError("DISPATCH_DENIED", 403);
                }
                return { version: 2, phase: "completed" as const };
              },
            );
          const scan = createSocialWorker(db, (_, platform) => {
            if (platform === "linkedin") throw new Error("offline");
            return {
              model,
              settlement: { finish: vi.fn() },
              runner: { runStep, reconcile: vi.fn() },
            };
          });
          expect(await scan(service, 1)).toEqual({ claimed: 1, completed: 1 });
          expect(denied).toHaveBeenCalledOnce();
          expect(runStep).toHaveBeenCalledTimes(2);
          await client`UPDATE creative_social_rollouts SET rag=false WHERE workspace_id=${workspaceId}`;
          // LinkedIn owns the oldest job but has no viable deployment. Even
          // with one slot, X must skip an older stopped RAG job in the same
          // workspace and run the approved brand-only job.
          expect(await start()(service, 1)).toEqual({
            claimed: 1,
            completed: 1,
          });
          expect(sent).toEqual(["one"]);
          expect(
            await db.transaction((tx) =>
              socialHealth(tx, unavailable, manifest.version),
            ),
          ).toBeNull();
          expect(
            await db.transaction((tx) =>
              socialHealth(tx, workspaceId, manifest.version, Date.now() + 10),
            ),
          ).toMatchObject({ enabledModes: ["brand_only"] });
          const [stopped] = await client`
 SELECT o.state->>'phase' AS phase FROM creative_social_text_operations o
 JOIN creative_social_operation_bindings b USING(workspace_id,actor_id,operation_id)
 WHERE o.workspace_id=${workspaceId} AND b.mode='rag'`;
          expect(stopped.phase).toBe("queued");
          await seed(db, client, "two");
          await seed(db, client, "unknown");
          const revoked = await seed(db, client, "revoked");
          await client`update creative_social_permissions set can_generate=false,version=version+1 where workspace_id=${revoked}`;
          await Promise.all([start()(service), start()(service)]);
          await start()(service);
          expect(sent.sort()).toEqual(["one", "two", "unknown"]);
          const rows =
            await client`select o.state->>'phase' as phase from creative_social_text_operations o join creative_social_rollouts r using(workspace_id) where r.deployment_id=${deploymentId}`;
          expect(rows.map((row) => row.phase).sort()).toEqual([
            "completed",
            "completed",
            "queued",
            "queued",
            "queued",
            "reconciliation_pending",
          ]);
          const health = (now: number) =>
            db.transaction((tx) =>
              socialHealth(tx, workspaceId, manifest.version, now),
            );
          expect(await health(Date.now() + 10)).toMatchObject({
            enabledModes: ["brand_only"],
          });
          expect(await health(Date.now() + 61000)).toBeNull();
          // A stopped mode is still eligible for expiry without dispatch.
          await client`UPDATE creative_social_text_operations
 SET state=jsonb_set(state,'{deadline}','1'::jsonb)
 WHERE workspace_id=${workspaceId} AND state->>'phase'='queued'`;
          expect(await start()(service, 1)).toEqual({
            claimed: 1,
            completed: 1,
          });
          const [expired] = await client`SELECT state->>'phase' AS phase
 FROM creative_social_text_operations WHERE workspace_id=${workspaceId} AND state->>'deadline'='1'`;
          expect(expired.phase).toBe("expired");
          expect(sent).toEqual(["one", "two", "unknown"]);
          expect(
            await db.transaction((tx) =>
              socialHealth(tx, unavailable, manifest.version),
            ),
          ).toBeNull();
        } finally {
          await client.end();
        }
      } finally {
        await control`DROP DATABASE ${control(name)}`;
      }
    } finally {
      await control.end();
    }
  },
  30000,
);

it("settles only the discovered effect with its original tenant and receipt locator even when no rollout is active", async () => {
  const service = serviceCapabilityForCli("creative.jobs.run");
  const locator = {
    workspaceId: randomUUID(),
    actorId: randomUUID(),
    operationId: randomUUID(),
    reservationId: randomUUID(),
    evidenceId: randomUUID(),
  };
  const finish = vi.fn(async () => "reconciliation_pending" as const);
  const execute = vi
    .fn()
    .mockResolvedValueOnce([])
    .mockResolvedValueOnce([
      {
        ...locator,
        platform: "x",
        modelVersion: manifest.version,
        planVersion: "social-text-v1",
        settlementVersion: "settlement",
      },
    ])
    .mockResolvedValue([]);
  const tx = { execute };
  const transaction = vi.fn(async (run) => run(tx));
  const runStep = vi.fn();
  const runner = createSocialWorker({ transaction }, () => ({
    model: { manifest, available: () => true },
    runner: { runStep, reconcile: vi.fn() },
    settlement: { finish },
  }));
  expect(await runner(service)).toEqual({ claimed: 0, completed: 0 });
  expect(finish).toHaveBeenCalledWith(tx, service, locator);
  expect(runStep).not.toHaveBeenCalled();
});

it("continues settlement for the next platform while a broken one cannot boot", async () => {
  const service = serviceCapabilityForCli("creative.jobs.run");
  const locator = () => ({
    workspaceId: randomUUID(),
    actorId: randomUUID(),
    operationId: randomUUID(),
    reservationId: randomUUID(),
    evidenceId: randomUUID(),
  });
  const failed = locator(),
    healthy = locator();
  const finish = vi.fn(async () => "settled" as const);
  const execute = vi
    .fn()
    .mockResolvedValueOnce([])
    .mockResolvedValueOnce([
      {
        ...failed,
        platform: "linkedin",
        modelVersion: manifest.version,
        planVersion: "social-text-v1",
        settlementVersion: "settlement",
      },
      {
        ...healthy,
        platform: "x",
        modelVersion: manifest.version,
        planVersion: "social-text-v1",
        settlementVersion: "settlement",
      },
    ])
    .mockResolvedValue([]);
  const tx = { execute };
  const transaction = vi.fn(async (run) => run(tx));
  const worker = createSocialWorker({ transaction }, (_, platform) => {
    if (platform === "linkedin") throw new Error("No approved model");
    return {
      model: { manifest, available: () => true },
      runner: { runStep: vi.fn(), reconcile: vi.fn() },
      settlement: { finish },
    };
  });
  expect(await worker(service, 1)).toEqual({ claimed: 0, completed: 0 });
  expect(finish).toHaveBeenCalledTimes(1);
  expect(finish).toHaveBeenCalledWith(tx, service, healthy);
});

it.each([
  ["DISPATCH_DENIED", 403, 1],
  ["TEXT_RUNNER_UNAVAILABLE", 503, 0],
] as const)(
  "isolates dispatch failures by scope for %s",
  async (code, status, claimed) => {
    const service = serviceCapabilityForCli("creative.jobs.run");
    const workspaceId = randomUUID();
    const job = () => ({
      workspaceId,
      actorId: randomUUID(),
      operationId: randomUUID(),
      platform: "x",
      version: 1,
      phase: "queued",
      expired: false,
    });
    const execute = vi
      .fn()
      .mockResolvedValueOnce([job(), job()])
      .mockResolvedValue([]);
    const transaction = vi.fn(async (run) => run({ execute }));
    const runStep = vi
      .fn()
      .mockRejectedValueOnce(new SocialPostError(code, status))
      .mockResolvedValueOnce({ version: 2, phase: "completed" });
    const worker = createSocialWorker({ transaction }, () => ({
      model: { manifest, available: () => true },
      runner: { runStep, reconcile: vi.fn() },
      settlement: { finish: vi.fn() },
    }));
    expect(await worker(service)).toEqual({ claimed, completed: claimed });
    expect(runStep).toHaveBeenCalledTimes(1 + claimed);
  },
);

it("skips an unapproved historical receipt and settles the next current receipt on the same platform", async () => {
  const service = serviceCapabilityForCli("creative.jobs.run");
  const row = (modelVersion: string) => ({
    workspaceId: randomUUID(),
    actorId: randomUUID(),
    operationId: randomUUID(),
    reservationId: randomUUID(),
    evidenceId: randomUUID(),
    platform: "x",
    modelVersion,
    planVersion: "social-text-v1",
    settlementVersion: "settlement",
  });
  const old = row("retired"),
    current = row(manifest.version);
  const finish = vi.fn(async () => "settled" as const);
  const execute = vi
    .fn()
    .mockResolvedValueOnce([])
    .mockResolvedValueOnce([old, current])
    .mockResolvedValue([]);
  const tx = { execute };
  const transaction = vi.fn(async (run) => run(tx));
  const worker = createSocialWorker({ transaction }, () => ({
    model: { manifest, available: () => true },
    runner: { runStep: vi.fn(), reconcile: vi.fn() },
    settlement: { finish },
  }));
  await worker(service, 1);
  expect(finish).toHaveBeenCalledOnce();
  expect(finish).toHaveBeenCalledWith(
    tx,
    service,
    expect.objectContaining({ evidenceId: current.evidenceId }),
  );
});
