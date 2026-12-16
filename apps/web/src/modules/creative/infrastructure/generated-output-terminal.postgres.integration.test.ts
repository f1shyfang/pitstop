import { createHash, randomUUID } from "node:crypto";
import { readFile } from "node:fs/promises";
import { Readable } from "node:stream";
import { setTimeout as delay } from "node:timers/promises";
import { fileURLToPath } from "node:url";
import type { S3ClientConfig } from "@aws-sdk/client-s3";
import { drizzle } from "drizzle-orm/postgres-js";
import postgres from "postgres";
import { afterAll, beforeAll, describe, expect, it, vi } from "vitest";
import type { Actor } from "@/lib/auth/actor";
import { requireWorkspaceInTransaction } from "@/lib/auth/workspace";
import type { AppDb, AppTx } from "@/lib/db";
import * as schema from "@/lib/db/schema";
import { serviceCapabilityForCli } from "@/lib/jobs/service";
import { getPilotStorageComposition } from "@/lib/pilot-storage-composition";
import type { PilotCompetitorRecoveryResult } from "@/modules/billing/application/pilot-ports";
import { beginPilotEnrollmentInTransaction } from "@/modules/billing/application/pilot-service";
import {
  PILOT_POLICY_HASH,
  PILOT_POLICY_VERSION,
} from "@/modules/billing/domain/pilot-policy";
import { createBillingConsumerRuntime } from "@/modules/billing/infrastructure/consumer-runtime";
import { createBillingIdentityRuntime } from "@/modules/billing/infrastructure/identity-runtime";
import {
  grantPilotWorkspaceInTransaction,
  installPilotPolicyInTransaction,
} from "@/modules/billing/infrastructure/pilot-repository";
import { BrandService } from "@/modules/brand/application/brand-service";
import { DrizzleBrandRepository } from "@/modules/brand/infrastructure/drizzle-brand-repository";
import { brandMediaLinks } from "@/modules/brand/infrastructure/media-schema";
import {
  brandCommandReceipts,
  brandProducts,
  brandProfiles,
  brandPromotions,
  brandRules,
} from "@/modules/brand/infrastructure/schema";
import {
  installBrandCompositionForTests,
  resetBrandCompositionForTests,
} from "@/modules/brand/presentation/runtime";
import {
  PILOT_OWNER_ENROLLMENT_DISCLOSURE_VERSION,
  recordPilotOwnerEnrollmentIntentInTransaction,
} from "@/modules/identity/application/pilot-enrollment";
import { PILOT_COMPETITOR_RECOVERY_DISCLOSURE_VERSION } from "@/modules/identity/application/pilot-recovery";
import { userId, workspaceId } from "@/modules/identity/domain/ids";
import type { GeneratedOutputStoragePort } from "../application/generated-output-storage";
import {
  createGenerationRunner,
  createGenerationService,
  type GenerationReferenceImagePort,
} from "../application/generation-jobs";
import type { PrivateObjectStoragePort } from "../application/media-service";
import type { CreativeTransaction } from "../domain/contracts";
import { createMediaHandlers } from "../presentation/media-handlers";
import { createAppCreativeSql } from "./app-creative-sql";
import { appendCreativeAudit } from "./audit";
import { createBrandReferenceImageMaterializer } from "./brand-reference-image-materializer";
import { creativeSqlRows, creativeSqlStatement } from "./drizzle-sql-bridge";
import { appendCreativeGenerationReceipt } from "./generated-output-terminal-evidence";
import { createPostgresGenerationAccess } from "./generation-access";
import { createGenerationBillingAdapter } from "./generation-billing-adapter";
import { createGenerationTerminalRuntime } from "./generation-terminal-runtime";
import { createS3GeneratedOutputStorage } from "./media/generated-output-storage";
import { createCreativePilotStorageOpeningCollector } from "./media/pilot-storage-opening";
import { createPostgresMediaUploadRepository } from "./media/postgres-media-repository";
import { createR2GeneratedOutputStorage } from "./media/r2-generated-output-storage";
import { createRequestMediaQuota } from "./media/request-media-quota";
import { createPrivateOutputMaterializer } from "./output-materializer";
import { createPostgresGenerationRepository } from "./postgres-generation-repository";
import type { GenerationProvider } from "./providers/contracts";
import {
  OPENAI_BRAND_IMAGE_MODEL_KEY,
  OPENAI_BRAND_IMAGE_MODEL_VERSION,
  OPENAI_BRAND_IMAGE_RESPONSES_MODEL,
} from "./providers/openai-brand-image-reference";
import { OpenAIGenerationProvider } from "./providers/openai-provider";
import { ReplicateGenerationProvider } from "./providers/replicate-provider";
import { sharedCreativeIdentity } from "./shared-identity";

const syntheticModelVersion = "c".repeat(64);
const nativeBrandReferenceBytes = Buffer.from(
  "iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mP8/x8AAwMCAO+aE2kAAAAASUVORK5CYII=",
  "base64",
);

const uploadOrigin = "https://brand-terminal.test.invalid";
const brandReferenceObjectVersion = "native-brand-reference-v1";

const bound = vi.hoisted(() => ({
  database: undefined as AppDb | undefined,
  clerkUserId: "",
}));
vi.mock("@clerk/nextjs/server", () => ({
  auth: async () => ({
    userId: bound.clerkUserId,
    sessionId: "owned-terminal-native",
  }),
}));
vi.mock("server-only", () => ({}));
vi.mock("@/lib/db", async (original) => ({
  ...(await original<Record<string, unknown>>()),
  getDb() {
    if (!bound.database)
      throw new Error("Owned native test database is not initialized");
    return bound.database;
  },
}));

const target = process.env.CREATIVE_TERMINAL_TEST_DATABASE_URL;
const namespace = `creative_terminal_${randomUUID().replaceAll("-", "")}`;
let controlledDeleteRequestSerial = 0;
let client: ReturnType<typeof postgres> | undefined;
let ownedSchema = false;

function safeTarget(raw: string) {
  const parsed = new URL(raw);
  const normalized = (value: string) => {
    const url = new URL(value);
    return `${["localhost", "[::1]"].includes(url.hostname) ? "127.0.0.1" : url.hostname}:${url.port || "5432"}${url.pathname}`;
  };
  if (
    !["postgres:", "postgresql:"].includes(parsed.protocol) ||
    !["127.0.0.1", "localhost", "[::1]"].includes(parsed.hostname) ||
    !/^\/test_[a-zA-Z0-9_]+$/.test(parsed.pathname) ||
    [process.env.DATABASE_URL, process.env.DATABASE_URL_UNPOOLED].some(
      (value) => value && normalized(value) === normalized(raw),
    )
  )
    throw new Error(
      "Terminal integration requires an explicit loopback test_* database distinct from application URLs",
    );
  return raw;
}

function asCreative(
  tx: AppTx,
  actor: Actor,
  id: string,
): Promise<CreativeTransaction> {
  return requireWorkspaceInTransaction(tx, actor, id, "member").then(
    (context) => ({
      appTx: tx,
      workspaceContext: context,
      unsafe: async <T extends Record<string, unknown>>(
        query: string,
        values: readonly unknown[] = [],
      ) =>
        creativeSqlRows<T>(
          await tx.execute(creativeSqlStatement(query, values)),
        ),
      audit: (event) =>
        appendCreativeAudit(tx, {
          ...event,
          workspaceId: id,
          actorId: actor.userId,
        }),
    }),
  );
}

describe.skipIf(!target)(
  "Atomic generated-output quota and original credit settlement",
  () => {
    beforeAll(async () => {
      if (!target) throw new Error("Explicit native test database is required");
      client = postgres(safeTarget(target), {
        max: 3,
        connect_timeout: 5,
        idle_timeout: 5,
        connection: {
          search_path: `${namespace},public`,
          statement_timeout: 15000,
          idle_in_transaction_session_timeout: 15000,
        },
        onnotice: () => {},
      });
      await client.unsafe(`CREATE SCHEMA ${namespace}`);
      ownedSchema = true;
      await client.unsafe(
        "CREATE EXTENSION IF NOT EXISTS vector WITH SCHEMA public; CREATE EXTENSION IF NOT EXISTS pgcrypto WITH SCHEMA public;",
      );
      const folder = fileURLToPath(
        new URL("../../../../drizzle/", import.meta.url),
      );
      const journal = JSON.parse(
        await readFile(`${folder}/meta/_journal.json`, "utf8"),
      ) as { entries: { tag: string }[] };
      // Each canonical statement is preserved while its public-schema references
      // are retargeted into this test's owned namespace. Hosted fresh migration
      // acceptance separately executes the actual Drizzle runner.
      for (const entry of journal.entries) {
        const sql = (await readFile(`${folder}/${entry.tag}.sql`, "utf8"))
          .replaceAll('"public".', `"${namespace}".`)
          .replaceAll("public.", `${namespace}.`);
        await client.unsafe(sql);
      }
      bound.database = drizzle(client, { schema }) as unknown as AppDb;
      const brandDb = drizzle(client, {
        schema: {
          brandCommandReceipts,
          brandProducts,
          brandProfiles,
          brandPromotions,
          brandRules,
          brandMediaLinks,
        },
      });
      installBrandCompositionForTests({
        service: new BrandService(new DrizzleBrandRepository(brandDb as never)),
      } as never);
      await bound.database.transaction((tx) =>
        installPilotPolicyInTransaction(tx),
      );
      vi.stubEnv(
        "INTERNAL_JOB_TOKEN",
        "brand-terminal-owned-native-token-000000000000",
      );
      vi.stubEnv("INTERNAL_JOB_SCOPES", "creative.jobs.run");
      vi.stubEnv("APP_ORIGIN", uploadOrigin);
    }, 30000);

    afterAll(async () => {
      try {
        if (client && ownedSchema)
          await client.unsafe(`DROP SCHEMA ${namespace} CASCADE`);
      } finally {
        bound.database = undefined;
        resetBrandCompositionForTests();
        await client?.end({ timeout: 5 });
        vi.unstubAllEnvs();
      }
    });

    async function uploadBrandReference(
      connection: NonNullable<typeof client>,
      actor: Actor,
      id: ReturnType<typeof workspaceId>,
    ) {
      bound.clerkUserId = actor.clerkUserId;
      const billing = createBillingConsumerRuntime({});
      const unused = async (): Promise<never> => {
        throw new Error("Unused Brand reference storage operation");
      };
      const uploadToken = "native-brand-reference-upload-token";
      const objectKey = (uploadId: string) =>
        `creative/private/${id}/uploads/${uploadId}`;
      const handlers = createMediaHandlers({
        identity: sharedCreativeIdentity,
        quotaForRequest: (request) =>
          createRequestMediaQuota({
            request,
            identity: sharedCreativeIdentity,
            billing,
          }),
        mediaRepository: createPostgresMediaUploadRepository,
        setRepository: () => {
          throw new Error("Unused media set repository");
        },
        personaRepository: () => {
          throw new Error("Unused persona repository");
        },
        logError(error) {
          throw error;
        },
        media: {
          storage: {
            issueRead: unused,
            putImmutable: unused,
            immutableKey: () => {
              throw new Error("Unused immutable key");
            },
            readImmutable: unused,
            readRange: unused,
            readRangeImmutable: unused,
            recoverMultipart: unused,
            remove: unused,
            uploadKey: ({ uploadId }) => objectKey(uploadId),
            async begin({ uploadId }) {
              return {
                objectKey: objectKey(uploadId),
                multipartUploadId: "native-brand-reference-multipart",
                partSize: 8_388_608,
                expectedParts: 1,
                parts: [
                  {
                    partNumber: 1,
                    url: "https://storage.test.invalid/part",
                    headers: {},
                  },
                ],
                storageOrigin: "https://storage.test.invalid",
                uploadToken,
                uploadTokenHash: createHash("sha256")
                  .update(uploadToken)
                  .digest("hex"),
              };
            },
            async sealAndReadForVerification() {
              return {
                bytes: nativeBrandReferenceBytes,
                objectVersion: brandReferenceObjectVersion,
              };
            },
          },
          probe: {
            async inspect() {
              return { kind: "image", mime: "image/png", width: 1, height: 1 };
            },
          },
        },
      });
      function request(path: string, body: unknown) {
        return new Request(
          `${uploadOrigin}/api/workspaces/${id}/creative/${path}`,
          {
            method: "POST",
            headers: {
              origin: uploadOrigin,
              "sec-fetch-site": "same-origin",
              "content-type": "application/json",
              "Idempotency-Key": randomUUID(),
            },
            body: JSON.stringify(body),
          },
        );
      }
      const begin = await handlers.uploads.POST(
        request("uploads", {
          context: "library",
          declaredBytes: nativeBrandReferenceBytes.byteLength,
        }),
      );
      expect(begin.status, JSON.stringify(await begin.clone().json())).toBe(
        201,
      );
      const session: { uploadId: string; uploadToken: string } = (
        await begin.json()
      ).data;
      const finalized = await handlers.finalize.POST(
        request(`media/${session.uploadId}/finalize`, {
          uploadToken: session.uploadToken,
          parts: [{ partNumber: 1, etag: "fixture-etag-0123456789" }],
        }),
        { params: Promise.resolve({ mediaId: session.uploadId }) },
      );
      expect(
        finalized.status,
        JSON.stringify(await finalized.clone().json()),
      ).toBe(200);
      const [asset] = await connection`
        SELECT version::text, object_key, storage_version FROM creative_media
        WHERE workspace_id=${id} AND id=${session.uploadId} AND status='ready'
      `;
      if (!asset)
        throw new Error("Brand reference upload did not become ready");
      expect(asset).toMatchObject({
        object_key: objectKey(session.uploadId),
        storage_version: brandReferenceObjectVersion,
      });
      const [profile] = await connection`
        INSERT INTO brand_profiles(workspace_id,revision,fields)
        VALUES(${id},1,${JSON.stringify({
          name: {
            value: "Terminal Acme",
            provenance: { source: "user", actorId: actor.userId },
          },
        })}::jsonb)
        RETURNING id`;
      await connection`
        INSERT INTO brand_media_links(workspace_id,profile_id,asset_id,asset_version,usage,ordinal)
        VALUES(${id},${profile.id},${session.uploadId},${asset.version},'general_photo',0)`;
      return {
        assetId: session.uploadId,
        version: String(asset.version),
        objectKey: objectKey(session.uploadId),
      };
    }

    async function fixture(
      options: {
        recoverCompetitors?: boolean | "after-commit-revoked";
        storageUpdatedAt?: string;
        brandReferenceImage?: boolean;
      } = {},
    ) {
      if (!client || !bound.database)
        throw new Error("Owned native database is missing");
      const connection = client;
      const database = bound.database;
      const actor = {
        userId: userId(randomUUID()),
        clerkUserId: `terminal-${randomUUID()}`,
        sessionId: "owned-terminal-native",
      } as Actor;
      const id = workspaceId(randomUUID());
      await connection`INSERT INTO users(id,email,clerk_user_id) VALUES(${actor.userId},${`${actor.userId}@terminal.invalid`},${actor.clerkUserId})`;
      await connection.begin(async (tx) => {
        await tx`INSERT INTO identity_workspaces(id,name,owner_user_id) VALUES(${id},'Owned terminal test',${actor.userId})`;
        await tx`INSERT INTO identity_memberships(workspace_id,user_id) VALUES(${id},${actor.userId})`;
      });
      await database.transaction(async (tx) => {
        const enrollment = await beginPilotEnrollmentInTransaction(tx, actor);
        const context = await requireWorkspaceInTransaction(
          tx,
          actor,
          id,
          "owner",
        );
        const operationId = randomUUID();
        await recordPilotOwnerEnrollmentIntentInTransaction(
          tx,
          actor,
          id,
          operationId,
          {
            policyVersion: PILOT_POLICY_VERSION,
            policyHash: PILOT_POLICY_HASH,
            disclosureVersion: PILOT_OWNER_ENROLLMENT_DISCLOSURE_VERSION,
          },
        );
        await grantPilotWorkspaceInTransaction(
          tx,
          context,
          { source: "owner_enrollment", operationId },
          enrollment,
          { "storage.bytes": createCreativePilotStorageOpeningCollector() },
        );
      });
      // Enroll while storage is empty, then charge the reference bytes through
      // the normal Pilot upload path so output capture shares a real balance.
      const brandReference = options.brandReferenceImage
        ? await uploadBrandReference(connection, actor, id)
        : undefined;
      let recovery: PilotCompetitorRecoveryResult | undefined;
      const recover = async () => {
        const competitorId = randomUUID();
        await connection`INSERT INTO intelligence_competitors(id,workspace_id,name,version) VALUES(${competitorId},${id},'Pre-existing terminal compatibility competitor',1)`;
        recovery = await database.transaction(async (tx) => {
          const context = await requireWorkspaceInTransaction(
            tx as unknown as AppTx,
            actor,
            id,
            "owner",
          );
          return getPilotStorageComposition().pilot.recoverPilotCompetitorCapacityInTransaction(
            tx as unknown as AppTx,
            context,
            {
              operationId: randomUUID(),
              disclosureVersion: PILOT_COMPETITOR_RECOVERY_DISCLOSURE_VERSION,
            },
          );
        });
      };
      if (options.recoverCompetitors === true) await recover();
      // Historical commercial compatibility only: these synthetic paid baselines
      // do not establish free-pilot admission or production pricing approval.
      const accountId = randomUUID();
      const catalog = `terminal-test-${randomUUID()}`;
      await connection`INSERT INTO billing_accounts(id,owner_actor_id) VALUES(${accountId},${actor.userId})`;
      await connection`INSERT INTO billing_workspace_links(id,account_id,workspace_id,ownership_version,state) VALUES(${randomUUID()},${accountId},${id},${actor.userId},'active')`;
      const action = {
        feature: "creative_generation",
        units: "7",
        inputSchema: {
          type: "object",
          properties: {
            inputHash: { type: "string", minLength: 64, maxLength: 64 },
            capabilityVersion: { type: "string", minLength: 1, maxLength: 80 },
            operation: { type: "string", minLength: 1, maxLength: 80 },
          },
          required: ["inputHash", "capabilityVersion", "operation"],
          additionalProperties: false,
        },
        outputPolicy: { mode: "fixed", outputCount: 1 },
      };
      await connection`INSERT INTO billing_catalog_versions(version,snapshot,source_hash,approved_by,approved_at,enabled_at) VALUES(${catalog},${JSON.stringify({ features: { creative_generation: true }, generationActions: { "creative.static": action, "creative.video": action } })}::jsonb,'test-only','test-only',now(),now())`;
      await connection`INSERT INTO billing_subscriptions(account_id,provider,status,catalog_version,plan_key,paid_period_start,paid_period_end) VALUES(${accountId},'test-only','active',${catalog},'test-only',now()-interval '1 day',now()+interval '1 day')`;
      await connection`INSERT INTO billing_credit_lots(account_id,origin_kind,origin_key,grant_period,units,available,reserved,captured,expired,revoked) VALUES(${accountId},'test_fixture',${`terminal-${accountId}`},'original-test-period',100,100,0,0,0,0)`;
      const identity = createBillingIdentityRuntime({
        database: () => database,
        actor: async () => actor,
      });
      const terminal = createGenerationTerminalRuntime({
        database,
        capability: () => serviceCapabilityForCli("creative.jobs.run"),
        billingOptions: { identity: identity.consumer },
      });
      const appSql = createAppCreativeSql();
      const referenceCapability = serviceCapabilityForCli("creative.jobs.run");
      const brandReferenceRead = vi.fn(async () => nativeBrandReferenceBytes);
      const brandReferenceMaterializer = createBrandReferenceImageMaterializer({
        sql: appSql,
        storage: { readImmutable: brandReferenceRead },
        probe: {
          async inspect(_bytes, mime) {
            return { kind: "image", mime, width: 1, height: 1 };
          },
        },
      });
      const referenceImages: GenerationReferenceImagePort = {
        canPrepare: brandReferenceMaterializer.canPrepare,
        materialize: (command) =>
          brandReferenceMaterializer.materialize({
            ...command,
            capability: referenceCapability,
          }),
      };
      const repository = createPostgresGenerationRepository(appSql);
      const service = createGenerationService({
        repository,
        access: createPostgresGenerationAccess(appSql),
        capabilities: {
          resolve: async ({ model }) => ({
            enabled: true,
            version:
              model === OPENAI_BRAND_IMAGE_MODEL_KEY
                ? OPENAI_BRAND_IMAGE_MODEL_VERSION
                : syntheticModelVersion,
          }),
        },
        billing: createGenerationBillingAdapter(terminal.billing),
        outputAdmission: terminal.admission,
        ...(options.brandReferenceImage ? { referenceImages } : {}),
      });
      const quote = await database.transaction(async (tx) => {
        await tx.execute(
          creativeSqlStatement(
            "SET TRANSACTION ISOLATION LEVEL REPEATABLE READ",
            [],
          ),
        );
        const creative = await asCreative(tx, actor, id);
        const prepared = await service.prepareQuote({
          tx: creative,
          workspaceId: id,
          actorId: actor.userId,
          idempotencyKey: `terminal-prepare-${randomUUID()}`,
          request: {
            operation: "image",
            formatKey: "ai",
            modeKey: "ai:image",
            model: options.brandReferenceImage
              ? OPENAI_BRAND_IMAGE_MODEL_KEY
              : "terminal-test-model",
            prompt: "Owned native terminal test",
            options: {},
            inspiration: [],
            media: [],
            sets: [],
            ...(options.brandReferenceImage
              ? { brandRef: { id, version: "1" } }
              : {}),
          },
        });
        return service.persistQuote(
          creative,
          await service.issueQuote(prepared, creative),
        );
      });
      if ("preparationError" in quote)
        throw new Error("Test quote preparation failed");
      if (options.storageUpdatedAt) {
        await connection`UPDATE billing_pilot_usage
          SET updated_at=${options.storageUpdatedAt}::timestamptz, version=version+1
          WHERE workspace_id=${id} AND meter='storage.bytes'`;
      }
      const approved = await database.transaction(async (tx) =>
        service.approve({
          tx: await asCreative(tx, actor, id),
          workspaceId: id,
          actorId: actor.userId,
          quoteId: quote.quoteId,
          approved: true,
          idempotencyKey: `terminal-approval-${randomUUID()}`,
        }),
      );
      const work = (await repository.getDueWork(20)).find(
        (item) => item.jobId === approved.jobId,
      );
      if (!work)
        throw new Error("Committed generation dispatch was not enqueued");
      const leaseToken = randomUUID();
      expect(
        await repository.claimWork({
          workId: work.id,
          leaseToken,
          leaseUntil: new Date(Date.now() + 30000),
        }),
      ).toBe(true);
      if (!repository.getClaimedJob)
        throw new Error("Claimed job lookup is missing");
      const job = await repository.getClaimedJob({
        jobId: approved.jobId,
        leaseToken,
      });
      if (!job) throw new Error("Current native claim is missing");
      if (options.recoverCompetitors === "after-commit-revoked") {
        const [before] = await connection`
          SELECT a.grant_id::text,u.held::text,u.opening_meter_sequence::text
          FROM billing_pilot_generated_output_allocations a
          JOIN billing_pilot_usage u ON u.grant_id=a.grant_id AND u.meter='storage.bytes'
          WHERE a.job_id=${job.id}`;
        expect(before).toMatchObject({
          held: "10485760",
          opening_meter_sequence: "1",
        });
        await recover();
        expect(recovery?.receipt.grantId).toBe(before?.grant_id);
        await connection`UPDATE billing_pilot_grants SET state='revoked',revoked_at=now() WHERE id=${before?.grant_id}`;
      }
      return {
        connection,
        database,
        actor,
        id,
        accountId,
        terminal,
        appSql,
        repository,
        work,
        leaseToken,
        job,
        recovery,
        brandReference,
        brandReferenceBytes: options.brandReferenceImage
          ? nativeBrandReferenceBytes
          : undefined,
        referenceImages,
        brandReferenceRead,
      };
    }

    async function revokeWorkspaceMembership(
      f: Awaited<ReturnType<typeof fixture>>,
    ) {
      const replacementUserId = userId(randomUUID());
      const replacementClerkId = `terminal-owner-replacement-${randomUUID()}`;
      await f.connection`INSERT INTO users(id,email,clerk_user_id) VALUES(${replacementUserId},${`${replacementUserId}@terminal.invalid`},${replacementClerkId})`;
      await f.connection`INSERT INTO identity_memberships(workspace_id,user_id) VALUES(${f.id},${replacementUserId})`;
      await f.connection`UPDATE identity_workspaces SET owner_user_id=${replacementUserId} WHERE id=${f.id}`;
      await f.connection`DELETE FROM identity_memberships WHERE workspace_id=${f.id} AND user_id=${f.actor.userId}`;
    }

    async function appendReceipt(
      f: Awaited<ReturnType<typeof fixture>>,
      input: Parameters<typeof appendCreativeGenerationReceipt>[1],
      leaseToken = input.leaseToken ?? f.leaseToken,
    ) {
      if (!f.repository.recordEvidence)
        throw new Error("Repository evidence adapter is missing");
      return f.repository.recordEvidence({ ...input, leaseToken });
    }

    const jobReceiptPayload = (
      f: Awaited<ReturnType<typeof fixture>>,
      additional: Record<string, unknown>,
    ) => ({
      workspaceId: f.id,
      jobId: f.job.id,
      actorId: f.actor.userId,
      inputHash: f.job.inputHash,
      operation: f.job.operation,
      ...additional,
    });

    async function appendSuccessfulProviderEvidence(
      f: Awaited<ReturnType<typeof fixture>>,
    ) {
      const binding = {
        workspaceId: f.id,
        jobId: f.job.id,
        leaseToken: f.leaseToken,
        claimFence: f.job.claimFence,
      };
      const common = {
        ...binding,
        providerKey: "replicate",
        providerClientRef: f.job.providerClientRef,
      };
      await appendReceipt(f, {
        ...common,
        receiptType: "dispatch_intent",
        payload: {
          workspaceId: f.id,
          jobId: f.job.id,
          actorId: f.actor.userId,
          inputHash: f.job.inputHash,
          operation: f.job.operation,
          model: f.job.inputSnapshot.model,
          modelVersion: syntheticModelVersion,
          clientReference: f.job.providerClientRef,
        },
      });
      await f.repository.markProvider({
        jobId: f.job.id,
        leaseToken: f.leaseToken,
        state: "running",
        externalId: `terminal-provider-${f.job.id}`,
      });
      const providerExternalId = `terminal-provider-${f.job.id}`;
      const observation = {
        workspaceId: f.id,
        jobId: f.job.id,
        actorId: f.actor.userId,
        inputHash: f.job.inputHash,
        operation: f.job.operation,
        modelVersion: syntheticModelVersion,
        status: "succeeded",
        authenticated: true,
        observedAt: new Date().toISOString(),
        outputCount: 1,
      };
      await appendReceipt(f, {
        ...common,
        receiptType: "provider_observation",
        attemptKey: `provider-${f.job.id}`,
        providerExternalId,
        payload: observation,
      });
      return { ...binding, providerExternalId };
    }

    function createControlledNativeRunner(
      f: Awaited<ReturnType<typeof fixture>>,
      options: {
        pausePut?: boolean;
        leaseToken?: string;
        providerOutcome?:
          | "succeeded"
          | "failed"
          | "canceled"
          | "empty"
          | "multiple";
        interruptAfterTerminalFailureCommit?: boolean;
        interruptAfterDeleteConfirmationCommit?: boolean;
        interruptBeforeCaptureCommit?: boolean;
        acknowledgeDispatchIntent?: () => Promise<void>;
        provider?: GenerationProvider;
        referenceImages?: GenerationReferenceImagePort;
        generatedOutputStorage?: GeneratedOutputStoragePort;
      } = {},
    ) {
      const artifactBytes = new Uint8Array([137, 80, 78, 71, 13, 10, 26, 10]);
      const artifactUrl = "https://test.replicate.delivery/native-output.png";
      const providerRequests: Array<{ url: string; method: string }> = [];
      const controlledFetch: typeof fetch = async (input, init) => {
        const url = String(input);
        const method = init?.method ?? "GET";
        providerRequests.push({ url, method });
        if (
          url === "https://api.replicate.com/v1/predictions" &&
          method === "POST"
        )
          return new Response(
            JSON.stringify({
              id: `prediction-${f.job.id}`,
              version: syntheticModelVersion,
              status:
                options.providerOutcome === "failed"
                  ? "failed"
                  : options.providerOutcome === "canceled"
                    ? "canceled"
                    : "succeeded",
              ...(options.providerOutcome === "empty"
                ? { output: [] }
                : options.providerOutcome === "multiple"
                  ? {
                      output: [
                        artifactUrl,
                        "https://test.replicate.delivery/native-output-2.png",
                      ],
                    }
                  : options.providerOutcome === "failed"
                    ? { error: "controlled terminal failure" }
                    : options.providerOutcome === "canceled"
                      ? { output: null }
                      : { output: artifactUrl }),
            }),
            { headers: { "content-type": "application/json" } },
          );
        if (url === artifactUrl && method === "GET")
          return new Response(artifactBytes, {
            headers: { "content-type": "image/png" },
          });
        throw new Error(
          `Unexpected controlled provider request: ${method} ${url}`,
        );
      };
      const provider = new ReplicateGenerationProvider({
        apiToken: "controlled-native-test-token",
        manualUncertaintyReconciliation: true,
        models: [
          {
            key: "terminal-test-model",
            version: syntheticModelVersion,
            operation: "image",
            allowedOptionKeys: [],
          },
        ],
        fetch: controlledFetch,
      });

      const storageRequests: Array<{
        method?: string;
        path?: string;
        headers: Record<string, string>;
        query?: Record<string, string>;
      }> = [];
      let signalPutStarted!: () => void;
      let completePut!: () => void;
      const putStarted = new Promise<void>((resolve) => {
        signalPutStarted = resolve;
      });
      const putGate = new Promise<void>((resolve) => {
        completePut = resolve;
      });
      const requestHandler = {
        async handle(request: {
          method?: string;
          path?: string;
          headers: Record<string, string>;
          query?: Record<string, string>;
        }) {
          storageRequests.push({ ...request, headers: { ...request.headers } });
          const isPut = request.method === "PUT";
          if (isPut && options.pausePut) {
            signalPutStarted();
            await putGate;
          }
          return {
            response: {
              statusCode: 200,
              headers: {
                "x-amz-request-id": isPut
                  ? "native-put-request"
                  : `native-delete-request-${++controlledDeleteRequestSerial}`,
                ...(isPut
                  ? { "x-amz-version-id": "native-object-version" }
                  : {}),
              },
              body: Readable.from([]),
            },
          };
        },
        destroy() {},
      };
      const generatedOutputStorage =
        options.generatedOutputStorage ??
        createS3GeneratedOutputStorage({
          bucket: "native-terminal-test",
          region: "us-east-1",
          sessionSecret: "0123456789abcdef0123456789abcdef",
          endpoint: "https://s3.test.invalid",
          accessKeyId: "controlled-test-access-key",
          secretAccessKey: "controlled-test-secret-key",
          requestHandler: requestHandler as S3ClientConfig["requestHandler"],
        });
      const probeCalls: string[] = [];
      const materializer = createPrivateOutputMaterializer({
        storage: {
          immutableKey: () => "unused-legacy-output-key",
        } as unknown as PrivateObjectStoragePort,
        generatedOutputStorage,
        probe: {
          async inspect(_bytes, mime) {
            probeCalls.push(mime);
            return { kind: "image", mime, width: 16, height: 16 };
          },
        },
      });
      const settlementErrors: unknown[] = [];
      const terminalSettlement = {
        async assertHeld(
          input: Parameters<typeof f.terminal.settlement.assertHeld>[0],
        ) {
          return f.terminal.settlement.assertHeld(input);
        },
        async capture(
          input: Parameters<typeof f.terminal.settlement.capture>[0],
        ) {
          try {
            return await f.terminal.settlement.capture(input);
          } catch (error) {
            settlementErrors.push(error);
            throw error;
          }
        },
        async release(
          input: Parameters<typeof f.terminal.settlement.release>[0],
        ) {
          try {
            return await f.terminal.settlement.release(input);
          } catch (error) {
            settlementErrors.push(error);
            throw error;
          }
        },
      };
      const repository = {
        ...f.repository,
        async getDueWork(limit: number) {
          const pending = await f.repository.getDueWork(100);
          return pending
            .filter((work) => work.jobId === f.job.id)
            .slice(0, limit);
        },
        ...(options.interruptBeforeCaptureCommit
          ? {
              async markVerifiedAndQueueCapture(
                _input: Parameters<
                  typeof f.repository.markVerifiedAndQueueCapture
                >[0],
              ) {
                throw new Error(
                  "controlled crash before output capture commit",
                );
              },
            }
          : {}),
        ...(options.interruptAfterTerminalFailureCommit
          ? {
              async recordTerminalFailure(
                input: Parameters<
                  NonNullable<typeof f.repository.recordTerminalFailure>
                >[0],
              ) {
                const recorded =
                  await f.repository.recordTerminalFailure!(input);
                throw Object.assign(
                  new Error("controlled crash after terminal decision commit"),
                  { recordedReceipt: recorded },
                );
              },
            }
          : {}),
        ...(options.interruptAfterDeleteConfirmationCommit ||
        options.acknowledgeDispatchIntent
          ? {
              async recordEvidence(
                input: Parameters<
                  NonNullable<typeof f.repository.recordEvidence>
                >[0],
              ) {
                const recorded = await f.repository.recordEvidence!(input);
                if (input.receiptType === "dispatch_intent")
                  await options.acknowledgeDispatchIntent?.();
                if (
                  input.receiptType === "output_delete_confirmed" &&
                  options.interruptAfterDeleteConfirmationCommit
                )
                  throw Object.assign(
                    new Error(
                      "controlled crash after delete confirmation commit",
                    ),
                    { recordedReceipt: recorded },
                  );
                return recorded;
              },
            }
          : {}),
      };
      const runner = createGenerationRunner({
        repository,
        billing: createGenerationBillingAdapter(f.terminal.billing),
        terminalSettlement,
        access: createPostgresGenerationAccess(f.appSql),
        providerFor: () => options.provider ?? provider,
        materializer,
        ...(options.referenceImages
          ? { referenceImages: options.referenceImages }
          : {}),
        createLeaseToken: options.leaseToken
          ? () => options.leaseToken!
          : randomUUID,
      });
      return {
        runner,
        generatedOutputStorage,
        providerRequests,
        storageRequests,
        probeCalls,
        settlementErrors,
        repository,
        putStarted,
        completePut: () => completePut(),
      };
    }

    it("binds the selected provider identity before any response can be settled", async () => {
      const f = await fixture();
      await appendReceipt(f, {
        workspaceId: f.id,
        jobId: f.job.id,
        leaseToken: f.leaseToken,
        claimFence: f.job.claimFence,
        receiptType: "dispatch_intent",
        providerKey: "openai",
        providerClientRef: f.job.providerClientRef,
        payload: jobReceiptPayload(f, {
          model: f.job.inputSnapshot.model,
          modelVersion: syntheticModelVersion,
          clientReference: f.job.providerClientRef,
        }),
      });
      await f.repository.markProvider({
        jobId: f.job.id,
        leaseToken: f.leaseToken,
        providerKey: "openai",
        state: "submitting",
      });
      expect((await f.repository.getJob(f.job.id))?.providerKey).toBe("openai");
      await expect(
        f.repository.markProvider({
          jobId: f.job.id,
          leaseToken: f.leaseToken,
          providerKey: "another-provider",
          state: "running",
        }),
      ).rejects.toThrow("Job lease or state changed.");
      await appendReceipt(f, {
        workspaceId: f.id,
        jobId: f.job.id,
        leaseToken: f.leaseToken,
        claimFence: f.job.claimFence,
        receiptType: "provider_observation",
        providerKey: "openai",
        providerClientRef: f.job.providerClientRef,
        providerExternalId: `resp_${f.job.id.replaceAll("-", "")}`,
        attemptKey: `provider-${f.job.id}`,
        payload: jobReceiptPayload(f, {
          modelVersion: syntheticModelVersion,
          status: "succeeded",
          authenticated: true,
          observedAt: new Date().toISOString(),
          outputCount: 1,
        }),
      });
      const rows =
        await f.connection`SELECT provider_key FROM creative_generation_receipts
        WHERE job_id=${f.job.id} ORDER BY receipt_sequence`;
      expect(rows.map((row) => row.provider_key)).toEqual(["openai", "openai"]);
    });

    it("captures Brand, submits its private reference through OpenAI, and settles the output", async () => {
      const f = await fixture({ brandReferenceImage: true });
      const referenceBytes = f.brandReferenceBytes;
      if (!f.brandReference || !referenceBytes)
        throw new Error("Controlled Brand reference fixture was not created");
      // Synthetic JPEG bytes and controlled probes/HTTP exercise the adapter
      // wiring; they do not establish live provider, decoder, or storage acceptance.
      const outputBytes = new Uint8Array([0xff, 0xd8, 0xff, 0xd9]);
      const responseId = `resp_${f.job.id.replaceAll("-", "")}`;
      const imageId = `ig_${f.job.id.replaceAll("-", "")}`;
      const providerRequests: Array<{ url: string; method: string }> = [];
      const requestBodies: Array<Record<string, unknown>> = [];
      let providerResponse: Record<string, unknown> | undefined;
      const controlledFetch: typeof fetch = async (input, init) => {
        const url = String(input);
        const method = init?.method ?? "GET";
        providerRequests.push({ url, method });
        if (
          url === "https://api.openai.com/v1/responses" &&
          method === "POST"
        ) {
          const request = JSON.parse(String(init?.body)) as Record<
            string,
            unknown
          >;
          requestBodies.push(request);
          const metadata = request.metadata as Record<string, unknown>;
          providerResponse = {
            id: responseId,
            model: OPENAI_BRAND_IMAGE_RESPONSES_MODEL,
            status: "completed",
            background: true,
            store: true,
            max_output_tokens: 512,
            max_tool_calls: 1,
            tool_choice: request.tool_choice,
            tools: request.tools,
            metadata,
            output: [
              {
                type: "image_generation_call",
                id: imageId,
                status: "completed",
                action: metadata.creative_action,
                result: Buffer.from(outputBytes).toString("base64"),
              },
            ],
          };
          return Response.json(providerResponse);
        }
        if (
          url === `https://api.openai.com/v1/responses/${responseId}` &&
          method === "GET" &&
          providerResponse
        )
          return Response.json(providerResponse);
        throw new Error(
          `Unexpected controlled OpenAI request: ${method} ${url}`,
        );
      };
      const provider = new OpenAIGenerationProvider({
        apiKey: "controlled-native-openai-key",
        manualUncertaintyReconciliation: true,
        fetch: controlledFetch,
      });
      const r2Requests: Array<{
        method?: string;
        path?: string;
        headers: Record<string, string>;
      }> = [];
      let r2Metadata: Record<string, string> = {};
      const r2Handler = {
        async handle(request: {
          method?: string;
          path?: string;
          headers: Record<string, string>;
        }) {
          r2Requests.push({ ...request, headers: { ...request.headers } });
          if (request.method === "PUT") {
            r2Metadata = {
              workspace: request.headers["x-amz-meta-workspace"] ?? "",
              job: request.headers["x-amz-meta-job"] ?? "",
              attempt: request.headers["x-amz-meta-attempt"] ?? "",
              sha256: request.headers["x-amz-meta-sha256"] ?? "",
            };
            return {
              response: {
                statusCode: 200,
                headers: {
                  "x-amz-request-id": "native-openai-r2-put",
                  etag: '"native-openai-r2-etag"',
                },
                body: Readable.from([]),
              },
            };
          }
          if (request.method === "HEAD" || request.method === "GET")
            return {
              response: {
                statusCode: 200,
                headers: {
                  "x-amz-request-id": `native-openai-r2-${request.method.toLowerCase()}`,
                  etag: '"native-openai-r2-etag"',
                  "content-length": String(outputBytes.byteLength),
                  "content-type": "image/jpeg",
                  "x-amz-meta-workspace": r2Metadata.workspace ?? "",
                  "x-amz-meta-job": r2Metadata.job ?? "",
                  "x-amz-meta-attempt": r2Metadata.attempt ?? "",
                  "x-amz-meta-sha256": r2Metadata.sha256 ?? "",
                },
                body:
                  request.method === "GET"
                    ? Readable.from([outputBytes])
                    : Readable.from([]),
              },
            };
          throw new Error(
            `Unexpected controlled R2 request: ${request.method}`,
          );
        },
        destroy() {},
      };
      const generatedOutputStorage = createR2GeneratedOutputStorage({
        accountId: "a".repeat(32),
        bucket: "native-openai-terminal",
        accessKeyId: "controlled-r2-access-key",
        secretAccessKey: "controlled-r2-secret-key",
        sessionSecret: "0123456789abcdef0123456789abcdef",
        requestHandler: r2Handler as S3ClientConfig["requestHandler"],
      });
      await f.repository.rescheduleWork({
        workId: f.work.id,
        leaseToken: f.leaseToken,
        delayMs: 0,
        errorCode: "native_fixture_claim_released",
      });
      const controlled = createControlledNativeRunner(f, {
        provider,
        referenceImages: f.referenceImages,
        generatedOutputStorage,
      });

      expect(await controlled.runner.runBatch(1)).toMatchObject({
        claimed: 1,
        completed: 1,
      });
      expect(await controlled.runner.runBatch(1)).toMatchObject({
        claimed: 1,
        completed: 1,
      });

      expect(f.brandReferenceRead).toHaveBeenCalledWith({
        workspaceId: f.id,
        objectKey: f.brandReference.objectKey,
        objectVersion: brandReferenceObjectVersion,
        maxBytes: expect.any(Number),
      });
      expect(providerRequests.map(({ method }) => method)).toEqual([
        "POST",
        "GET",
      ]);
      expect(r2Requests.map(({ method }) => method)).toEqual([
        "PUT",
        "HEAD",
        "GET",
      ]);
      expect(r2Requests[0]?.headers["if-none-match"]).toBe("*");
      expect(r2Requests[0]?.headers["x-amz-version-id"]).toBeUndefined();
      expect(requestBodies).toHaveLength(1);
      const request = requestBodies.at(0);
      if (!request) throw new Error("OpenAI request body was not captured");
      expect(request.model).toBe(OPENAI_BRAND_IMAGE_RESPONSES_MODEL);
      expect(request).toMatchObject({
        background: true,
        store: true,
        max_output_tokens: 512,
        max_tool_calls: 1,
        tools: [
          {
            type: "image_generation",
            model: OPENAI_BRAND_IMAGE_MODEL_VERSION,
            action: "edit",
            quality: "low",
            size: "1024x1024",
            output_format: "jpeg",
          },
        ],
        tool_choice: { type: "image_generation" },
      });
      expect(request.metadata).toMatchObject({
        creative_client_reference: f.job.providerClientRef,
        creative_model_version: OPENAI_BRAND_IMAGE_MODEL_VERSION,
        creative_action: "edit",
        creative_size: "1024x1024",
      });
      const requestInput = request.input as Array<{
        content: Array<Record<string, unknown>>;
      }>;
      const inputContent = requestInput[0]?.content ?? [];
      expect(inputContent[0]?.text).toContain("Terminal Acme");
      expect(inputContent[1]?.image_url).toBe(
        `data:image/png;base64,${referenceBytes.toString("base64")}`,
      );

      const [persisted] = await f.connection`
        SELECT j.input_snapshot,j.input_hash,j.result_manifest,
          j.execution_state,j.settlement_state,j.output_quota_state,
          j.provider_key,j.provider_external_id,q.input_snapshot AS quote_snapshot,
          q.input_hash AS quote_hash,
          q.capability_version,p.input_snapshot AS preparation_snapshot,
          p.input_hash AS preparation_hash,p.status AS preparation_status,
          o.state AS credit_state,a.state AS capacity_state,u.used::text,u.held::text,
          l.captured::text,
          (SELECT count(*)::int FROM creative_media
            WHERE source_job_id=j.id AND status='ready') AS media_count
          FROM creative_jobs j JOIN creative_quotes q
            ON q.workspace_id=j.workspace_id AND q.id=j.quote_id
          JOIN creative_brand_preparations p
            ON p.workspace_id=q.workspace_id AND p.id=q.brand_preparation_id
          JOIN billing_operations o ON o.id::text=j.reservation_id
          JOIN billing_pilot_generated_output_allocations a ON a.job_id=j.id
          JOIN billing_pilot_usage u ON u.grant_id=a.grant_id AND u.meter='storage.bytes'
          JOIN billing_credit_lots l ON l.account_id=o.account_id
          WHERE j.id=${f.job.id}`;
      const brand = (
        persisted.input_snapshot.references as Record<string, unknown>
      ).brand as Record<string, unknown>;
      expect(brand).toMatchObject({
        schemaVersion: 2,
        workspaceId: f.id,
        knowledgeRevision: 1,
      });
      expect(brand.contentHash).toMatch(/^[0-9a-f]{64}$/);
      expect(persisted.input_snapshot).toEqual(persisted.quote_snapshot);
      expect(persisted.input_hash).toBe(persisted.quote_hash);
      expect(persisted.input_snapshot).toEqual(persisted.preparation_snapshot);
      expect(persisted.input_hash).toBe(persisted.preparation_hash);
      expect(persisted.preparation_status).toBe("quoted");
      expect(
        (persisted.result_manifest as Record<string, unknown>).brandSnapshot,
      ).toEqual(brand);
      const manifestObjects = (
        persisted.result_manifest as {
          objects: Array<{ objectVersion?: unknown }>;
        }
      ).objects;
      const objectVersion = String(manifestObjects[0]?.objectVersion ?? "");
      const [claimPayload, claimSignature] = objectVersion.split(".");
      if (!claimPayload || !claimSignature)
        throw new Error("R2 signed object identity was not persisted");
      const claim = JSON.parse(
        Buffer.from(claimPayload, "base64url").toString("utf8"),
      ) as Record<string, unknown>;
      expect(claim).toMatchObject({
        purpose: "generated-output",
        workspaceId: f.id,
        jobId: f.job.id,
        mime: "image/jpeg",
        byteSize: outputBytes.byteLength,
        requestId: "native-openai-r2-put",
        checksumSha256: createHash("sha256").update(outputBytes).digest("hex"),
      });
      expect(claim).not.toHaveProperty("versionId");
      expect(brand.media).toMatchObject({
        completeness: "complete",
        assets: [
          {
            assetId: f.brandReference.assetId,
            version: f.brandReference.version,
            usage: "general_photo",
          },
        ],
      });
      expect(persisted.input_hash).toMatch(/^[0-9a-f]{64}$/);
      expect(persisted).toMatchObject({
        execution_state: "output_verified",
        settlement_state: "captured",
        output_quota_state: "committed",
        provider_key: "openai",
        provider_external_id: responseId,
        capability_version: OPENAI_BRAND_IMAGE_MODEL_VERSION,
        credit_state: "captured",
        capacity_state: "used",
        used: String(referenceBytes.byteLength + outputBytes.byteLength),
        held: "0",
        captured: "7",
        media_count: 1,
      });
      expect(JSON.stringify(persisted.input_snapshot)).not.toContain(
        "data:image/",
      );
      expect(JSON.stringify(persisted.input_snapshot)).not.toContain(
        f.brandReference.objectKey,
      );
      const [receipts] = await f.connection`
        SELECT count(*) FILTER (WHERE receipt_type='dispatch_intent')::int AS dispatches,
          count(*) FILTER (WHERE receipt_type='provider_observation')::int AS observations,
          min(provider_key) AS provider_key,
          min(payload->>'modelVersion') FILTER (
            WHERE receipt_type='provider_observation'
          ) AS model_version
          FROM creative_generation_receipts WHERE job_id=${f.job.id}`;
      expect(receipts).toEqual({
        dispatches: 1,
        observations: 1,
        provider_key: "openai",
        model_version: OPENAI_BRAND_IMAGE_MODEL_VERSION,
      });
    });

    it("does not start provider submission when the job lease expires while waiting for its row lock", async () => {
      const f = await fixture();
      let signalLocked!: (pid: number) => void;
      const locked = new Promise<number>((resolve) => {
        signalLocked = resolve;
      });
      let releaseLock!: () => void;
      const released = new Promise<void>((resolve) => {
        releaseLock = resolve;
      });
      const holder = f.connection.begin(async (tx) => {
        const [backend] = await tx`SELECT pg_backend_pid() AS pid`;
        await tx`SELECT id FROM creative_jobs WHERE id=${f.job.id} FOR UPDATE`;
        signalLocked(Number(backend.pid));
        await released;
        // The contender's transaction timestamp is already fixed. Give it a
        // short live lease, then hold the row until that lease has expired.
        await tx`UPDATE creative_jobs SET lease_until=clock_timestamp()+interval '1 second' WHERE id=${f.job.id}`;
        await new Promise((resolve) => setTimeout(resolve, 1100));
      });
      const holderPid = await locked;
      const dispatch = f.repository
        .markProvider({
          jobId: f.job.id,
          leaseToken: f.leaseToken,
          providerKey: "openai",
          state: "submitting",
        })
        .then(
          () => ({ status: "resolved" as const }),
          (error: unknown) => ({ status: "rejected" as const, error }),
        );
      const deadline = Date.now() + 5000;
      let blocked = false;
      while (Date.now() < deadline) {
        const [wait] = await f.connection`
          SELECT EXISTS (
            SELECT 1 FROM pg_stat_activity
             WHERE wait_event_type='Lock'
               AND ${holderPid}=ANY(pg_blocking_pids(pid))
               AND query ILIKE '%UPDATE creative_jobs SET execution_state%'
          ) AS blocked`;
        if (wait.blocked) {
          blocked = true;
          break;
        }
        await new Promise((resolve) => setTimeout(resolve, 10));
      }
      if (!blocked) {
        releaseLock();
        await holder;
        await dispatch;
        throw new Error(
          "Provider state update did not wait on the locked job.",
        );
      }

      releaseLock();
      await holder;
      const result = await dispatch;
      expect(result.status).toBe("rejected");
      if (result.status === "rejected")
        expect(result.error).toMatchObject({
          message: "Job lease or state changed.",
        });
      expect((await f.repository.getJob(f.job.id))?.executionState).toBe(
        "queued",
      );
    });

    it("keeps unknown PUTs unresolved, rejects stale evidence, and replays durable receipts after reclaim", async () => {
      const f = await fixture();
      await appendSuccessfulProviderEvidence(f);
      const attemptKey = `put-${f.job.id}`;
      const assetId = randomUUID();
      const objectKey = `generated/${f.id}/${f.job.id}/${assetId}`;
      const checksumSha256 = "a".repeat(64);
      const intent = await appendReceipt(f, {
        workspaceId: f.id,
        jobId: f.job.id,
        leaseToken: f.leaseToken,
        claimFence: f.job.claimFence,
        receiptType: "output_put_intent",
        attemptKey,
        objectKey,
        payload: {
          workspaceId: f.id,
          jobId: f.job.id,
          actorId: f.actor.userId,
          inputHash: f.job.inputHash,
          operation: f.job.operation,
          writeAttemptKey: attemptKey,
          assetId,
          objectKey,
          checksumSha256,
          byteSize: 128,
        },
      });
      const unknown = await appendReceipt(f, {
        workspaceId: f.id,
        jobId: f.job.id,
        leaseToken: f.leaseToken,
        claimFence: f.job.claimFence,
        receiptType: "output_put_unknown",
        attemptKey,
        objectKey,
        payload: jobReceiptPayload(f, {
          intentReceiptId: intent.id,
          outcome: "unknown",
        }),
      });
      await expect(
        appendReceipt(f, {
          workspaceId: f.id,
          jobId: f.job.id,
          leaseToken: f.leaseToken,
          claimFence: f.job.claimFence,
          receiptType: "output_put_intent",
          attemptKey: `replacement-${attemptKey}`,
          objectKey: `${objectKey}-replacement`,
          payload: {
            workspaceId: f.id,
            jobId: f.job.id,
            actorId: f.actor.userId,
            inputHash: f.job.inputHash,
            operation: f.job.operation,
            writeAttemptKey: `replacement-${attemptKey}`,
            assetId: randomUUID(),
            objectKey: `${objectKey}-replacement`,
            checksumSha256,
            byteSize: 128,
          },
        }),
      ).rejects.toThrow(/earlier PUT attempt is unresolved/);

      await f.connection`UPDATE creative_jobs SET lease_until=now()-interval '1 second' WHERE id=${f.job.id}`;
      await f.connection`UPDATE creative_outbox SET lease_until=now()-interval '1 second' WHERE id=${f.work.id}`;
      await expect(
        appendReceipt(f, {
          workspaceId: f.id,
          jobId: f.job.id,
          leaseToken: f.leaseToken,
          claimFence: f.job.claimFence,
          receiptType: "output_put_unknown",
          attemptKey,
          objectKey,
          payload: jobReceiptPayload(f, {
            intentReceiptId: intent.id,
            outcome: "unknown",
          }),
        }),
      ).rejects.toThrow(/claim is stale/);

      const nextLeaseToken = randomUUID();
      expect(
        await f.repository.claimWork({
          workId: f.work.id,
          leaseToken: nextLeaseToken,
          leaseUntil: new Date(Date.now() + 30000),
        }),
      ).toBe(true);
      if (!f.repository.getClaimedJob)
        throw new Error("Claimed job lookup is missing");
      const reclaimed = await f.repository.getClaimedJob({
        jobId: f.job.id,
        leaseToken: nextLeaseToken,
      });
      if (!reclaimed) throw new Error("Reclaimed native claim is missing");
      const replay = await appendReceipt(
        f,
        {
          workspaceId: f.id,
          jobId: f.job.id,
          leaseToken: nextLeaseToken,
          claimFence: reclaimed.claimFence,
          receiptType: "output_put_unknown",
          attemptKey,
          objectKey,
          payload: jobReceiptPayload(f, {
            intentReceiptId: intent.id,
            outcome: "unknown",
          }),
        },
        nextLeaseToken,
      );
      expect(replay).toEqual(unknown);
    });

    it("runs a real Replicate adapter and output materializer through native dispatch and capture", async () => {
      const f = await fixture();
      await f.repository.rescheduleWork({
        workId: f.work.id,
        leaseToken: f.leaseToken,
        delayMs: 0,
        errorCode: "native_fixture_claim_released",
      });
      const controlled = createControlledNativeRunner(f);
      expect(await controlled.runner.runBatch(1)).toEqual({
        claimed: 1,
        completed: 1,
      });
      const captureRun = await controlled.runner.runBatch(1);
      if (captureRun.completed !== 1 && controlled.settlementErrors.length > 0)
        throw controlled.settlementErrors.at(-1);
      expect(captureRun).toEqual({
        claimed: 1,
        completed: 1,
      });
      const job = await f.repository.getJob(f.job.id);
      expect(job).toMatchObject({
        executionState: "output_verified",
        settlementState: "captured",
        outputQuotaState: "committed",
      });
      expect(controlled.providerRequests).toHaveLength(2);
      expect(controlled.providerRequests.map(({ method }) => method)).toEqual([
        "POST",
        "GET",
      ]);
      expect(controlled.storageRequests.map(({ method }) => method)).toEqual([
        "PUT",
      ]);
      expect(controlled.probeCalls).toEqual(["image/png"]);
      const [result] = await f.connection`SELECT o.state AS credit_state,
        a.state AS capacity_state,u.used::text,u.held::text,l.available::text,
        l.reserved::text,l.captured::text,j.output_quota_state,
        (SELECT count(*)::int FROM creative_media WHERE source_job_id=j.id AND status='ready') AS media_count
        FROM creative_jobs j JOIN billing_operations o ON o.id::text=j.reservation_id
        JOIN billing_pilot_generated_output_allocations a ON a.job_id=j.id
        JOIN billing_pilot_usage u ON u.grant_id=a.grant_id AND u.meter='storage.bytes'
        JOIN billing_credit_lots l ON l.account_id=o.account_id WHERE j.id=${f.job.id}`;
      expect(result).toEqual({
        credit_state: "captured",
        capacity_state: "used",
        used: "8",
        held: "0",
        available: "93",
        reserved: "0",
        captured: "7",
        output_quota_state: "committed",
        media_count: 1,
      });
    });

    it.each(["failed", "canceled", "empty", "multiple"] as const)(
      "persists a %s provider decision before dispatch work can be replayed",
      async (providerOutcome) => {
        const f = await fixture();
        await f.repository.rescheduleWork({
          workId: f.work.id,
          leaseToken: f.leaseToken,
          delayMs: 0,
          errorCode: "native_fixture_claim_released",
        });
        const interrupted = createControlledNativeRunner(f, {
          providerOutcome,
          interruptAfterTerminalFailureCommit: true,
        });
        expect(await interrupted.runner.runBatch(1)).toEqual({
          claimed: 1,
          completed: 0,
        });
        expect(
          interrupted.providerRequests.map(({ method }) => method),
        ).toEqual(["POST"]);
        expect(interrupted.storageRequests).toHaveLength(0);
        expect(interrupted.probeCalls).toHaveLength(0);
        const [decision] = await f.connection`SELECT count(*)::int AS count,
          min(payload->>'status') AS status,min(payload->>'outputCount') AS output_count,
          bool_and(payload->>'authenticated'='true') AS authenticated,
          count(provider_external_id)::int AS bound_provider_ids
          FROM creative_generation_receipts WHERE job_id=${f.job.id}
          AND receipt_type='provider_observation'`;
        expect(decision).toEqual({
          count: 1,
          status:
            providerOutcome === "empty" || providerOutcome === "multiple"
              ? "succeeded"
              : providerOutcome,
          output_count: providerOutcome === "multiple" ? "2" : "0",
          authenticated: true,
          bound_provider_ids: 1,
        });
        const [rejection] = await f.connection`SELECT count(*)::int AS count,
          min(r.payload->>'reasonCode') AS reason,
          min(r.payload->>'outputCount') AS output_count,
          min(r.payload->>'providerObservationReceiptId') AS observation_id,
          count(r.provider_external_id)::int AS bound_provider_ids,
          min(r.provider_external_id) AS provider_external_id,
          (SELECT min(id::text) FROM creative_generation_receipts
            WHERE job_id=${f.job.id} AND receipt_type='provider_observation') AS observation_receipt_id,
          (SELECT min(provider_external_id) FROM creative_generation_receipts
            WHERE job_id=${f.job.id} AND receipt_type='provider_observation') AS observed_provider_id
          FROM creative_generation_receipts r WHERE r.job_id=${f.job.id}
            AND r.receipt_type='output_rejected'`;
        if (providerOutcome === "multiple") {
          expect(rejection).toMatchObject({
            count: 1,
            reason: "OUTPUT_COUNT_INVALID",
            output_count: "2",
            bound_provider_ids: 1,
          });
          expect(rejection.observation_id).toBe(
            rejection.observation_receipt_id,
          );
          expect(rejection.provider_external_id).toBe(
            rejection.observed_provider_id,
          );
        } else {
          expect(rejection.count).toBe(0);
        }

        await f.connection`UPDATE creative_outbox SET next_attempt_at=now() WHERE job_id=${f.job.id} AND status='pending'`;
        const replay = createControlledNativeRunner(f, { providerOutcome });
        for (let attempt = 0; attempt < 4; attempt += 1) {
          await replay.runner.runBatch(10);
          const [state] =
            await f.connection`SELECT settlement_state FROM creative_jobs WHERE id=${f.job.id}`;
          if (state.settlement_state === "released") break;
        }
        expect(replay.providerRequests).toHaveLength(0);
        expect(replay.storageRequests).toHaveLength(0);
        expect(replay.probeCalls).toHaveLength(0);
        const [result] =
          await f.connection`SELECT j.execution_state,j.settlement_state,j.output_quota_state,
          o.state AS credit_state,a.state AS capacity_state,u.used::text,u.held::text,
          l.available::text,l.reserved::text,l.captured::text,
          (SELECT count(*)::int FROM creative_generation_receipts r WHERE r.job_id=j.id
            AND r.receipt_type='provider_observation') AS observations
          ,(SELECT count(*)::int FROM creative_generation_receipts r WHERE r.job_id=j.id
            AND r.receipt_type='output_rejected') AS rejected_outputs
          FROM creative_jobs j JOIN billing_operations o ON o.id::text=j.reservation_id
          JOIN billing_pilot_generated_output_allocations a ON a.job_id=j.id
          JOIN billing_pilot_usage u ON u.grant_id=a.grant_id AND u.meter='storage.bytes'
          JOIN billing_credit_lots l ON l.account_id=o.account_id WHERE j.id=${f.job.id}`;
        expect(result).toMatchObject({
          execution_state: "failed_definitive",
          settlement_state: "released",
          output_quota_state: "released",
          credit_state: "released",
          capacity_state: "released",
          used: "0",
          held: "0",
          available: "100",
          reserved: "0",
          captured: "0",
          observations: 1,
          rejected_outputs: providerOutcome === "multiple" ? 1 : 0,
        });
      },
    );

    it("reuses a committed exact-delete receipt after cleanup is interrupted before intent completion", async () => {
      const f = await fixture();
      await f.repository.rescheduleWork({
        workId: f.work.id,
        leaseToken: f.leaseToken,
        delayMs: 0,
        errorCode: "native_fixture_claim_released",
      });
      const controlled = createControlledNativeRunner(f, {
        leaseToken: f.leaseToken,
        interruptAfterDeleteConfirmationCommit: true,
        interruptBeforeCaptureCommit: true,
      });
      expect(await controlled.runner.runBatch(1)).toEqual({
        claimed: 1,
        completed: 0,
      });
      expect(controlled.storageRequests.map(({ method }) => method)).toEqual([
        "PUT",
      ]);
      await f.connection`UPDATE creative_outbox SET next_attempt_at=now() WHERE id=${f.work.id} AND status='pending'`;
      const materializationLease = randomUUID();
      expect(
        await f.repository.claimWork({
          workId: f.work.id,
          leaseToken: materializationLease,
          leaseUntil: new Date(Date.now() + 30000),
        }),
      ).toBe(true);
      await f.repository.markOutputFailed({
        jobId: f.job.id,
        leaseToken: materializationLease,
        errorCode: "NATIVE_CLEANUP_REPLAY_TEST",
      });
      await f.repository.finishWork({
        workId: f.work.id,
        leaseToken: materializationLease,
      });
      const interrupted = await controlled.runner.runBatch(10);
      expect(interrupted.claimed).toBeGreaterThanOrEqual(1);
      expect(controlled.storageRequests.map(({ method }) => method)).toEqual([
        "PUT",
        "DELETE",
      ]);
      const [confirmed] = await f.connection`SELECT count(*)::int AS count,
        min(provider_request_id) AS request_id
        FROM creative_generation_receipts WHERE job_id=${f.job.id}
          AND receipt_type='output_delete_confirmed'`;
      expect(confirmed.count).toBe(1);
      expect(confirmed.request_id).toMatch(/^native-delete-request-\d+$/);

      await f.connection`UPDATE creative_outbox SET next_attempt_at=now() WHERE job_id=${f.job.id} AND kind='cleanup' AND status='pending'`;
      const replay = createControlledNativeRunner(f, {
        interruptAfterDeleteConfirmationCommit: false,
      });
      for (let attempt = 0; attempt < 4; attempt += 1) {
        await replay.runner.runBatch(10);
        const [state] =
          await f.connection`SELECT settlement_state FROM creative_jobs WHERE id=${f.job.id}`;
        if (state.settlement_state === "released") break;
      }
      expect(replay.storageRequests.map(({ method }) => method)).toEqual([]);
      const [result] =
        await f.connection`SELECT j.execution_state,j.settlement_state,j.output_quota_state,
        o.state AS credit_state,a.state AS capacity_state,u.used::text,u.held::text,
        l.available::text,l.reserved::text,l.captured::text,
        (SELECT count(*)::int FROM creative_generation_receipts r WHERE r.job_id=j.id
          AND r.receipt_type='output_delete_confirmed') AS confirmed_deletes,
        (SELECT count(*)::int FROM creative_media m WHERE m.source_job_id=j.id
          AND m.status='ready') AS ready_media
        FROM creative_jobs j JOIN billing_operations o ON o.id::text=j.reservation_id
        JOIN billing_pilot_generated_output_allocations a ON a.job_id=j.id
        JOIN billing_pilot_usage u ON u.grant_id=a.grant_id AND u.meter='storage.bytes'
        JOIN billing_credit_lots l ON l.account_id=o.account_id WHERE j.id=${f.job.id}`;
      expect(result).toMatchObject({
        execution_state: "failed_definitive",
        settlement_state: "released",
        output_quota_state: "released",
        credit_state: "released",
        capacity_state: "released",
        used: "0",
        held: "0",
        available: "100",
        reserved: "0",
        captured: "0",
        confirmed_deletes: 1,
        ready_media: 0,
      });
    });

    it("keeps a delayed PUT unresolved across claims, then acknowledges and deletes only its exact late version", async () => {
      const f = await fixture();
      await f.repository.rescheduleWork({
        workId: f.work.id,
        leaseToken: f.leaseToken,
        delayMs: 0,
        errorCode: "native_fixture_claim_released",
      });
      const oldLeaseToken = randomUUID();
      const controlled = createControlledNativeRunner(f, {
        pausePut: true,
        leaseToken: oldLeaseToken,
      });
      const oldRunner = controlled.runner.runBatch(1);
      await controlled.putStarted;
      if (!f.repository.getClaimedJob)
        throw new Error("Claimed job lookup is missing");
      const oldClaim = await f.repository.getClaimedJob({
        jobId: f.job.id,
        leaseToken: oldLeaseToken,
      });
      if (!oldClaim) throw new Error("Paused native PUT claim is missing");

      await f.connection`UPDATE creative_jobs SET lease_until=now()-interval '1 second' WHERE id=${f.job.id}`;
      await f.connection`UPDATE creative_outbox SET lease_until=now()-interval '1 second' WHERE id=${f.work.id}`;
      const newLeaseToken = randomUUID();
      expect(
        await f.repository.claimWork({
          workId: f.work.id,
          leaseToken: newLeaseToken,
          leaseUntil: new Date(Date.now() + 30000),
        }),
      ).toBe(true);
      if (!f.repository.getClaimedJob)
        throw new Error("Claimed job lookup is missing");
      const newClaim = await f.repository.getClaimedJob({
        jobId: f.job.id,
        leaseToken: newLeaseToken,
      });
      if (!newClaim) throw new Error("Reclaimed native claim is missing");
      await expect(
        f.terminal.settlement.capture({
          job: newClaim,
          leaseToken: newLeaseToken,
          claimFence: newClaim.claimFence,
        }),
      ).rejects.toThrow(/PUT attempt remains unresolved/);
      await expect(
        f.terminal.settlement.release({
          job: newClaim,
          leaseToken: newLeaseToken,
          claimFence: newClaim.claimFence,
        }),
      ).rejects.toThrow(/PUT attempt remains unresolved/);

      controlled.completePut();
      await expect(oldRunner).rejects.toThrow();
      const reclaimed = await f.repository.getClaimedJob({
        jobId: f.job.id,
        leaseToken: newLeaseToken,
      });
      if (!reclaimed) throw new Error("Current native claim was lost");
      const materialization = reclaimed.materializationIntents?.["0"];
      if (
        !materialization ||
        typeof materialization.writeAttemptKey !== "string" ||
        typeof materialization.objectKey !== "string" ||
        typeof materialization.putIntentReceiptId !== "string" ||
        typeof materialization.assetId !== "string" ||
        typeof materialization.checksumSha256 !== "string" ||
        typeof materialization.byteSize !== "number"
      )
        throw new Error("Persisted paused PUT intent is incomplete");
      const objectKey = materialization.objectKey;
      const objectVersion = Buffer.from(
        JSON.stringify({
          purpose: "object",
          workspaceId: f.id,
          key: objectKey,
          versionId: "native-object-version",
        }),
      ).toString("base64url");
      await expect(
        appendReceipt(
          f,
          {
            workspaceId: f.id,
            jobId: f.job.id,
            leaseToken: oldLeaseToken,
            claimFence: oldClaim.claimFence,
            receiptType: "output_put_confirmed",
            attemptKey: materialization.writeAttemptKey,
            objectKey,
            objectVersion,
            providerRequestId: "native-put-request",
            payload: jobReceiptPayload(f, {
              intentReceiptId: materialization.putIntentReceiptId,
              writeAttemptKey: materialization.writeAttemptKey,
              assetId: materialization.assetId,
              checksumSha256: materialization.checksumSha256,
              byteSize: materialization.byteSize,
            }),
          },
          oldLeaseToken,
        ),
      ).rejects.toThrow(/claim is stale/);

      const confirmed = await appendReceipt(f, {
        workspaceId: f.id,
        jobId: f.job.id,
        leaseToken: newLeaseToken,
        claimFence: newClaim.claimFence,
        receiptType: "output_put_confirmed",
        attemptKey: materialization.writeAttemptKey,
        objectKey,
        objectVersion,
        providerRequestId: "native-put-request",
        payload: jobReceiptPayload(f, {
          intentReceiptId: materialization.putIntentReceiptId,
          writeAttemptKey: materialization.writeAttemptKey,
          assetId: materialization.assetId,
          checksumSha256: materialization.checksumSha256,
          byteSize: materialization.byteSize,
        }),
      });
      await f.repository.recordMaterializedOutput({
        jobId: f.job.id,
        leaseToken: newLeaseToken,
        index: 0,
        objectKey,
        objectVersion,
      });
      const deleteIntent = await appendReceipt(f, {
        workspaceId: f.id,
        jobId: f.job.id,
        leaseToken: newLeaseToken,
        claimFence: newClaim.claimFence,
        receiptType: "output_delete_intent",
        attemptKey: materialization.writeAttemptKey,
        objectKey,
        objectVersion,
        payload: jobReceiptPayload(f, {
          writeAttemptKey: materialization.writeAttemptKey,
          objectVersion,
          outcome: "delete_requested",
        }),
      });
      const deleted = await controlled.generatedOutputStorage.delete({
        workspaceId: f.id,
        jobId: f.job.id,
        writeAttemptKey: materialization.writeAttemptKey,
        objectKey,
        objectVersion,
      });
      await appendReceipt(f, {
        workspaceId: f.id,
        jobId: f.job.id,
        leaseToken: newLeaseToken,
        claimFence: newClaim.claimFence,
        receiptType: "output_delete_confirmed",
        attemptKey: materialization.writeAttemptKey,
        objectKey,
        objectVersion,
        providerRequestId: deleted.requestId,
        payload: jobReceiptPayload(f, {
          deleteIntentReceiptId: deleteIntent.id,
          outcome: "deleted",
        }),
      });
      await f.repository.markOutputFailed({
        jobId: f.job.id,
        leaseToken: newLeaseToken,
        errorCode: "LATE_OUTPUT_QUARANTINED",
      });
      const releaseJob = await f.repository.getClaimedJob({
        jobId: f.job.id,
        leaseToken: newLeaseToken,
      });
      if (!releaseJob) throw new Error("Current release claim is missing");
      await f.terminal.settlement.release({
        job: releaseJob,
        leaseToken: newLeaseToken,
        claimFence: releaseJob.claimFence,
      });
      expect(controlled.storageRequests.map(({ method }) => method)).toEqual([
        "PUT",
        "DELETE",
      ]);
      const [result] = await f.connection`SELECT o.state AS credit_state,
        a.state AS capacity_state,u.used::text,u.held::text,l.available::text,
        l.reserved::text,l.captured::text,j.settlement_state,j.output_quota_state,
        (SELECT count(*)::int FROM creative_generation_receipts
          WHERE job_id=j.id AND receipt_type='output_put_confirmed') AS confirmed_puts,
        (SELECT count(*)::int FROM creative_generation_receipts
          WHERE job_id=j.id AND receipt_type='output_delete_confirmed') AS confirmed_deletes
        FROM creative_jobs j JOIN billing_operations o ON o.id::text=j.reservation_id
        JOIN billing_pilot_generated_output_allocations a ON a.job_id=j.id
        JOIN billing_pilot_usage u ON u.grant_id=a.grant_id AND u.meter='storage.bytes'
        JOIN billing_credit_lots l ON l.account_id=o.account_id WHERE j.id=${f.job.id}`;
      expect(result).toEqual({
        credit_state: "released",
        capacity_state: "released",
        used: "0",
        held: "0",
        available: "100",
        reserved: "0",
        captured: "0",
        settlement_state: "released",
        output_quota_state: "released",
        confirmed_puts: 1,
        confirmed_deletes: 1,
      });
    });

    it("retains the original holds when the committed dispatch intent is acknowledged after the deadline", async () => {
      const f = await fixture();
      await f.repository.rescheduleWork({
        workId: f.work.id,
        leaseToken: f.leaseToken,
        delayMs: 0,
        errorCode: "native_fixture_claim_released",
      });
      let startedAt = 0;
      let acknowledged = false;
      const controlled = createControlledNativeRunner(f, {
        async acknowledgeDispatchIntent() {
          const [receipt] =
            await f.connection`SELECT j.execution_state,j.provider_key,
            (SELECT count(*)::int FROM creative_generation_receipts
             WHERE job_id=j.id AND receipt_type='dispatch_intent') AS count
            FROM creative_jobs j WHERE j.id=${f.job.id}`;
          expect(receipt).toEqual({
            count: 1,
            execution_state: "submitting",
            provider_key: "replicate",
          });
          await delay(Math.max(1, startedAt + 30_150 - performance.now()));
          acknowledged = true;
        },
      });
      startedAt = performance.now();
      expect(await controlled.runner.runBatch(1)).toEqual({
        claimed: 1,
        completed: 0,
      });
      expect(acknowledged).toBe(true);
      expect(controlled.providerRequests).toEqual([]);
      expect(controlled.storageRequests).toEqual([]);
      const [state] = await f.connection`SELECT j.execution_state,
        o.state AS credit_state,a.state AS capacity_state,u.used::text,u.held::text
        FROM creative_jobs j JOIN billing_operations o ON o.id::text=j.reservation_id
        JOIN billing_pilot_generated_output_allocations a ON a.job_id=j.id
        JOIN billing_pilot_usage u ON u.grant_id=a.grant_id AND u.meter='storage.bytes'
        WHERE j.id=${f.job.id}`;
      expect(state).toEqual({
        execution_state: "reconciling",
        credit_state: "reserved",
        capacity_state: "held",
        used: "0",
        held: "10485760",
      });
    }, 45_000);

    it("reconciles a legacy queued job with an original dispatch receipt after membership revocation", async () => {
      const f = await fixture();
      if (!f.appSql.withServiceWorkspace)
        throw new Error("Missing workspace adapter.");
      await f.appSql.withServiceWorkspace(f.id, f.actor.userId, (tx) =>
        appendCreativeGenerationReceipt(tx, {
          workspaceId: f.id,
          jobId: f.job.id,
          leaseToken: f.leaseToken,
          claimFence: f.job.claimFence,
          receiptType: "dispatch_intent",
          providerKey: "replicate",
          providerClientRef: f.job.providerClientRef,
          payload: jobReceiptPayload(f, {
            model: f.job.inputSnapshot.model,
            modelVersion: syntheticModelVersion,
            clientReference: f.job.providerClientRef,
          }),
        }),
      );
      await f.repository.rescheduleWork({
        workId: f.work.id,
        leaseToken: f.leaseToken,
        delayMs: 0,
        errorCode: "native_interrupted_dispatch",
      });
      await expect(
        f.database.transaction(async (tx) =>
          f.repository.cancelQueuedJob({
            tx: await asCreative(tx, f.actor, f.id),
            workspaceId: f.id,
            actorId: f.actor.userId,
            jobId: f.job.id,
          }),
        ),
      ).rejects.toThrow(/queued job can be canceled/);
      await revokeWorkspaceMembership(f);
      const controlled = createControlledNativeRunner(f);
      await controlled.runner.runBatch(1);
      const [job] =
        await f.connection`SELECT execution_state,settlement_state,output_quota_state,provider_key
        FROM creative_jobs WHERE id=${f.job.id}`;
      expect(job).toEqual({
        execution_state: "reconciling",
        settlement_state: "reserved",
        output_quota_state: "reserved",
        provider_key: "replicate",
      });
      expect(controlled.providerRequests).toEqual([]);
      expect(controlled.storageRequests).toEqual([]);
    });

    it("excludes a queued generation and refunds its original credits when membership is revoked before dispatch", async () => {
      const f = await fixture();
      await f.repository.rescheduleWork({
        workId: f.work.id,
        leaseToken: f.leaseToken,
        delayMs: 0,
        errorCode: "native_fixture_claim_released",
      });
      await revokeWorkspaceMembership(f);
      const controlled = createControlledNativeRunner(f);
      for (let attempt = 0; attempt < 3; attempt += 1) {
        await controlled.runner.runBatch(10);
        const [current] =
          await f.connection`SELECT settlement_state FROM creative_jobs WHERE id=${f.job.id}`;
        if (current.settlement_state === "released") break;
      }
      const [job] =
        await f.connection`SELECT execution_state,settlement_state,output_quota_state FROM creative_jobs WHERE id=${f.job.id}`;
      expect(job).toEqual({
        execution_state: "failed_definitive",
        settlement_state: "released",
        output_quota_state: "released",
      });
      expect(controlled.providerRequests).toHaveLength(0);
      expect(controlled.storageRequests).toHaveLength(0);
      expect(controlled.probeCalls).toHaveLength(0);
      const [remainingWork] = await f.connection`SELECT count(*)::int AS count
        FROM creative_outbox WHERE job_id=${f.job.id} AND status IN ('pending','leased')`;
      expect(remainingWork.count).toBe(0);
      const [result] = await f.connection`SELECT o.state AS credit_state,
        a.state AS capacity_state,u.used::text,u.held::text,l.available::text,
        l.reserved::text,l.captured::text,
        (SELECT count(*)::int FROM creative_generation_receipts
          WHERE job_id=j.id AND receipt_type='never_dispatched') AS exclusions,
        (SELECT count(*)::int FROM creative_generation_receipts
          WHERE job_id=j.id AND receipt_type='dispatch_intent') AS dispatches
        FROM creative_jobs j JOIN billing_operations o ON o.id::text=j.reservation_id
        JOIN billing_pilot_generated_output_allocations a ON a.job_id=j.id
        JOIN billing_pilot_usage u ON u.grant_id=a.grant_id AND u.meter='storage.bytes'
        JOIN billing_credit_lots l ON l.account_id=o.account_id WHERE j.id=${f.job.id}`;
      expect(result).toEqual({
        credit_state: "released",
        capacity_state: "released",
        used: "0",
        held: "0",
        available: "100",
        reserved: "0",
        captured: "0",
        exclusions: 1,
        dispatches: 0,
      });
    });

    it.each([false, true, "after-commit-revoked"] as const)(
      "captures one verified object, then releases its exact deleted storage version (competitor recovery=%s)",
      async (recoverCompetitors) => {
        const f = await fixture({ recoverCompetitors });
        if (recoverCompetitors) {
          if (!f.recovery)
            throw new Error("Competitor recovery fixture missing");
          expect(f.recovery).toMatchObject({
            delivery: "accepted",
            receipt: {
              workspaceId: f.id,
              activeCompetitors: "1",
              archivedCompetitors: "0",
            },
          });
        }
        const recoveryGrantId = f.recovery?.receipt.grantId;
        const openingLineage = async () =>
          f.connection<
            {
              grant_id: string;
              header_count: number;
              recovery_header_id: string | null;
              generated_output_grant_id: string;
              competitor_opening_sequence: string;
              competitor_used: string | null;
              storage_opening_sequence: string;
              storage_used: string;
              storage_held: string;
            }[]
          >`
          SELECT g.id::text AS grant_id,
            (SELECT count(*)::int FROM billing_pilot_opening_headers h WHERE h.workspace_id=${f.id}) AS header_count,
            (SELECT h.id::text FROM billing_pilot_opening_headers h WHERE h.workspace_id=${f.id} AND h.recovery_operation_id IS NOT NULL) AS recovery_header_id,
            (SELECT a.grant_id::text FROM billing_pilot_generated_output_allocations a WHERE a.job_id=${f.job.id}) AS generated_output_grant_id,
            (SELECT u.opening_meter_sequence::text FROM billing_pilot_usage u WHERE u.grant_id=g.id AND u.meter='intelligence.competitors') AS competitor_opening_sequence,
            (SELECT u.used::text FROM billing_pilot_usage u WHERE u.grant_id=g.id AND u.meter='intelligence.competitors') AS competitor_used,
            (SELECT u.opening_meter_sequence::text FROM billing_pilot_usage u WHERE u.grant_id=g.id AND u.meter='storage.bytes') AS storage_opening_sequence,
            (SELECT u.used::text FROM billing_pilot_usage u WHERE u.grant_id=g.id AND u.meter='storage.bytes') AS storage_used,
            (SELECT u.held::text FROM billing_pilot_usage u WHERE u.grant_id=g.id AND u.meter='storage.bytes') AS storage_held
          FROM billing_pilot_grants g WHERE g.workspace_id=${f.id}
        `;
        const beforeTerminal = await openingLineage();
        expect(beforeTerminal).toEqual([
          {
            grant_id: recoveryGrantId ?? beforeTerminal[0]?.grant_id,
            header_count: recoverCompetitors ? 2 : 1,
            recovery_header_id: f.recovery?.receipt.evidenceId ?? null,
            generated_output_grant_id:
              recoveryGrantId ?? beforeTerminal[0]?.grant_id,
            competitor_opening_sequence: recoverCompetitors ? "2" : "1",
            competitor_used: recoverCompetitors ? "1" : null,
            storage_opening_sequence: "1",
            storage_used: "0",
            storage_held: "10485760",
          },
        ]);
        await appendSuccessfulProviderEvidence(f);
        const attemptKey = `capture-put-${f.job.id}`;
        const assetId = randomUUID();
        const objectKey = `generated/${f.id}/${f.job.id}/${assetId}`;
        const objectVersion = `version-${randomUUID()}`;
        const checksumSha256 = "b".repeat(64);
        const byteSize = 128;
        const intent = await appendReceipt(f, {
          workspaceId: f.id,
          jobId: f.job.id,
          leaseToken: f.leaseToken,
          claimFence: f.job.claimFence,
          receiptType: "output_put_intent",
          attemptKey,
          objectKey,
          payload: {
            workspaceId: f.id,
            jobId: f.job.id,
            actorId: f.actor.userId,
            inputHash: f.job.inputHash,
            operation: f.job.operation,
            writeAttemptKey: attemptKey,
            assetId,
            objectKey,
            checksumSha256,
            byteSize,
          },
        });
        await appendReceipt(f, {
          workspaceId: f.id,
          jobId: f.job.id,
          leaseToken: f.leaseToken,
          claimFence: f.job.claimFence,
          receiptType: "output_put_confirmed",
          attemptKey,
          objectKey,
          objectVersion,
          payload: jobReceiptPayload(f, {
            intentReceiptId: intent.id,
            writeAttemptKey: attemptKey,
            assetId,
            checksumSha256,
            byteSize,
          }),
        });
        const reservationId = f.job.outputQuotaReservationId;
        if (!reservationId)
          throw new Error("Generated-output reservation is missing");
        const manifestObject = {
          assetId,
          reservationId,
          sourceJobId: f.job.id,
          objectKey,
          objectVersion,
          mime: "image/png",
          checksumSha256,
          byteSize,
          width: 16,
          height: 16,
        };
        await f.repository.markVerifiedAndQueueCapture({
          jobId: f.job.id,
          leaseToken: f.leaseToken,
          manifest: { objects: [manifestObject] },
        });
        await f.terminal.settlement.capture({
          job: f.job,
          leaseToken: f.leaseToken,
          claimFence: f.job.claimFence,
        });
        const afterCapture = await openingLineage();
        expect(afterCapture).toEqual([
          {
            ...beforeTerminal[0]!,
            storage_used: "128",
            storage_held: "0",
          },
        ]);

        const tamperedKey = `${objectKey}/tampered`;
        await expect(
          f.connection.begin(async (tx) => {
            await tx`UPDATE creative_media SET object_key=${tamperedKey}
            WHERE workspace_id=${f.id} AND id=${assetId}`;
            await tx`UPDATE creative_jobs SET result_manifest=jsonb_set(
              result_manifest,'{objects,0,objectKey}',to_jsonb(${tamperedKey}::text),false)
            WHERE workspace_id=${f.id} AND id=${f.job.id}`;
          }),
        ).rejects.toThrow(
          /Ready generated output requires committed byte capacity|Generated output differs from its immutable accounted object/,
        );
        const [unchanged] = await f.connection`SELECT m.object_key AS media_key,
        j.result_manifest->'objects'->0->>'objectKey' AS manifest_key
        FROM creative_media m JOIN creative_jobs j ON j.workspace_id=m.workspace_id AND j.id=m.source_job_id
        WHERE m.workspace_id=${f.id} AND m.id=${assetId}`;
        expect(unchanged).toEqual({
          media_key: objectKey,
          manifest_key: objectKey,
        });

        const deleteIntent = await appendReceipt(f, {
          workspaceId: f.id,
          jobId: f.job.id,
          leaseToken: f.leaseToken,
          claimFence: f.job.claimFence,
          receiptType: "output_delete_intent",
          attemptKey,
          objectKey,
          objectVersion,
          payload: jobReceiptPayload(f, { outcome: "delete_requested" }),
        });
        await appendReceipt(f, {
          workspaceId: f.id,
          jobId: f.job.id,
          leaseToken: f.leaseToken,
          claimFence: f.job.claimFence,
          receiptType: "output_delete_confirmed",
          attemptKey,
          objectKey,
          objectVersion,
          providerRequestId: `delete-${randomUUID()}`,
          payload: jobReceiptPayload(f, {
            deleteIntentReceiptId: deleteIntent.id,
            outcome: "deleted",
          }),
        });
        await f.terminal.settlement.release({
          job: f.job,
          leaseToken: f.leaseToken,
          claimFence: f.job.claimFence,
        });
        const [result] = await f.connection`SELECT o.state AS credit_state,
        a.state AS capacity_state,u.used::text,u.held::text,l.available::text,
        l.reserved::text,l.captured::text,j.settlement_state,j.output_quota_state,
        (SELECT status FROM creative_media WHERE source_job_id=j.id AND object_key=${objectKey} AND storage_version=${objectVersion}) AS media_status,
        (SELECT quota_state FROM creative_media WHERE source_job_id=j.id AND object_key=${objectKey} AND storage_version=${objectVersion}) AS media_quota_state
        FROM creative_jobs j JOIN billing_operations o ON o.id::text=j.reservation_id
        JOIN billing_pilot_generated_output_allocations a ON a.job_id=j.id
        JOIN billing_pilot_usage u ON u.grant_id=a.grant_id AND u.meter='storage.bytes'
        JOIN billing_credit_lots l ON l.account_id=o.account_id WHERE j.id=${f.job.id}`;
        expect(result).toEqual({
          credit_state: "captured",
          capacity_state: "released",
          used: "0",
          held: "0",
          available: "93",
          reserved: "0",
          captured: "7",
          settlement_state: "captured",
          output_quota_state: "released",
          media_status: "archived",
          media_quota_state: "deleted",
        });
        expect(await openingLineage()).toEqual([
          {
            ...beforeTerminal[0]!,
            storage_used: "0",
            storage_held: "0",
          },
        ]);
      },
    );

    it("releases original credits and capacity after genuine dispatch exclusion, including revoked membership", async () => {
      const f = await fixture();
      expect(f.job.reservationId).not.toBe(f.job.outputQuotaReservationId);
      await excludeDispatch(f);
      await revokeWorkspaceMembership(f);
      await f.terminal.settlement.release({
        job: f.job,
        leaseToken: f.leaseToken,
        claimFence: f.job.claimFence,
      });
      const [result] =
        await f.connection`SELECT o.state AS credit_state,a.state AS capacity_state,
      u.used::text,u.held::text,l.available::text,l.reserved::text,l.captured::text,j.settlement_state,
      (SELECT count(*)::int FROM creative_media WHERE source_job_id=j.id) AS deliverables
      FROM creative_jobs j JOIN billing_operations o ON o.id::text=j.reservation_id
      JOIN billing_pilot_generated_output_allocations a ON a.job_id=j.id
      JOIN billing_pilot_usage u ON u.grant_id=a.grant_id AND u.meter='storage.bytes'
      JOIN billing_credit_lots l ON l.account_id=o.account_id WHERE j.id=${f.job.id}`;
      expect(result).toEqual({
        credit_state: "released",
        capacity_state: "released",
        used: "0",
        held: "0",
        available: "100",
        reserved: "0",
        captured: "0",
        settlement_state: "released",
        deliverables: 0,
      });
      if (!f.appSql.withServiceWorkspace)
        throw new Error("Service adapter is missing");
      await expect(
        f.appSql.withServiceWorkspace(f.id, f.actor.userId, (tx) =>
          appendCreativeGenerationReceipt(tx, {
            workspaceId: f.id,
            jobId: f.job.id,
            leaseToken: f.leaseToken,
            claimFence: f.job.claimFence,
            receiptType: "dispatch_intent",
            providerKey: "replicate",
            providerClientRef: f.job.providerClientRef,
            payload: {
              workspaceId: f.id,
              jobId: f.job.id,
              actorId: f.actor.userId,
              inputHash: f.job.inputHash,
              operation: f.job.operation,
              modelVersion: syntheticModelVersion,
              clientReference: f.job.providerClientRef,
            },
          }),
        ),
      ).rejects.toThrow(/Resource not found/);
    });
    async function excludeDispatch(f: Awaited<ReturnType<typeof fixture>>) {
      if (!f.appSql.withServiceWorkspace)
        throw new Error("Service workspace adapter is missing");
      await f.appSql.withServiceWorkspace(f.id, f.actor.userId, (tx) =>
        appendCreativeGenerationReceipt(tx, {
          workspaceId: f.id,
          jobId: f.job.id,
          leaseToken: f.leaseToken,
          claimFence: f.job.claimFence,
          receiptType: "never_dispatched",
          payload: {
            workspaceId: f.id,
            jobId: f.job.id,
            actorId: f.actor.userId,
            inputHash: f.job.inputHash,
            operation: f.job.operation,
          },
        }),
      );
      await f.repository.markProvider({
        jobId: f.job.id,
        leaseToken: f.leaseToken,
        state: "failed_definitive",
      });
    }

    it("holds and releases generated-output usage when the current clock trails the persisted timestamp", async () => {
      const storageUpdatedAt = "2099-01-01T00:00:00Z";
      const f = await fixture({ storageUpdatedAt });
      const readUsage = async () => {
        const [usage] = await f.connection`SELECT held::text,version::text,
          updated_at=${storageUpdatedAt}::timestamptz AS timestamp_preserved
          FROM billing_pilot_usage WHERE workspace_id=${f.id} AND meter='storage.bytes'`;
        return usage;
      };
      const reserved = await readUsage();
      expect(reserved).toMatchObject({
        held: "10485760",
        timestamp_preserved: true,
      });
      await excludeDispatch(f);
      await f.terminal.settlement.release({
        job: f.job,
        leaseToken: f.leaseToken,
        claimFence: f.job.claimFence,
      });
      expect(await readUsage()).toEqual({
        held: "0",
        timestamp_preserved: true,
        version: String(BigInt(reserved.version) + BigInt(1)),
      });
    });

    it("rolls both ledgers back when the credit ledger rejects after the byte transition", async () => {
      const f = await fixture();
      await excludeDispatch(f);
      const guard = `reject_credit_${randomUUID().replaceAll("-", "")}`;
      await f.connection.unsafe(`CREATE FUNCTION ${namespace}.${guard}() RETURNS trigger LANGUAGE plpgsql AS $$
        BEGIN IF NEW.operation_id='${f.job.reservationId}'::uuid AND NEW.event_kind='released' THEN
          RAISE EXCEPTION 'owned-credit-settlement-failure'; END IF; RETURN NEW; END; $$;
        CREATE TRIGGER ${guard} BEFORE INSERT ON billing_ledger FOR EACH ROW EXECUTE FUNCTION ${namespace}.${guard}();`);
      try {
        await expect(
          f.terminal.settlement.release({
            job: f.job,
            leaseToken: f.leaseToken,
            claimFence: f.job.claimFence,
          }),
        ).rejects.toMatchObject({
          cause: expect.objectContaining({
            message: "owned-credit-settlement-failure",
          }),
        });
        const [result] =
          await f.connection`SELECT o.state AS credit_state,a.state AS byte_state,
          u.held::text,l.available::text,l.reserved::text,l.captured::text,j.output_quota_state,j.settlement_state,
          (SELECT count(*)::int FROM billing_pilot_generated_output_effects WHERE job_id=j.id) AS byte_effects
          FROM creative_jobs j JOIN billing_operations o ON o.id::text=j.reservation_id
          JOIN billing_pilot_generated_output_allocations a ON a.job_id=j.id
          JOIN billing_pilot_usage u ON u.grant_id=a.grant_id AND u.meter='storage.bytes'
          JOIN billing_credit_lots l ON l.account_id=o.account_id WHERE j.id=${f.job.id}`;
        expect(result).toEqual({
          credit_state: "reserved",
          byte_state: "held",
          held: "10485760",
          available: "93",
          reserved: "7",
          captured: "0",
          output_quota_state: "reserved",
          settlement_state: "release_pending",
          byte_effects: 1,
        });
      } finally {
        await f.connection.unsafe(
          `DROP TRIGGER ${guard} ON billing_ledger; DROP FUNCTION ${namespace}.${guard}();`,
        );
      }
      await f.terminal.settlement.release({
        job: f.job,
        leaseToken: f.leaseToken,
        claimFence: f.job.claimFence,
      });
      const [operation] =
        await f.connection`SELECT state FROM billing_operations WHERE id=${f.job.reservationId}`;
      expect(operation.state).toBe("released");
    });

    it("settles the original expired credit lot instead of granting released units in a new period", async () => {
      const f = await fixture();
      await excludeDispatch(f);
      await f.connection`UPDATE billing_credit_lots SET expires_at=now()-interval '1 second' WHERE account_id=${f.accountId}`;
      const [nextLot] =
        await f.connection`INSERT INTO billing_credit_lots(account_id,origin_kind,origin_key,grant_period,units,available,reserved,captured,expired,revoked)
        VALUES(${f.accountId},'test_fixture',${`new-period-${f.accountId}`},'next-test-period',100,100,0,0,0,0) RETURNING id`;
      await f.terminal.settlement.release({
        job: f.job,
        leaseToken: f.leaseToken,
        claimFence: f.job.claimFence,
      });
      const lots =
        await f.connection`SELECT grant_period,available::text,reserved::text,captured::text,expired::text
        FROM billing_credit_lots WHERE account_id=${f.accountId} ORDER BY grant_period`;
      expect(lots).toEqual([
        {
          grant_period: "next-test-period",
          available: "100",
          reserved: "0",
          captured: "0",
          expired: "0",
        },
        {
          grant_period: "original-test-period",
          available: "93",
          reserved: "0",
          captured: "0",
          expired: "7",
        },
      ]);
      const [newAllocations] =
        await f.connection`SELECT count(*)::int AS count FROM billing_allocations WHERE operation_id=${f.job.reservationId} AND lot_id=${nextLot.id}`;
      expect(newAllocations.count).toBe(0);
    });
  },
);
