import { createHash, randomUUID } from "node:crypto";
import { readFile } from "node:fs/promises";
import { fileURLToPath } from "node:url";
import { sql } from "drizzle-orm";
import { drizzle } from "drizzle-orm/postgres-js";
import postgres from "postgres";
import { afterAll, beforeAll, describe, expect, it, vi } from "vitest";
import type { Actor } from "@/lib/auth/actor";
import {
  type WorkspaceContext,
  withWorkspaceMutationInDb,
} from "@/lib/auth/workspace";
import type { AppDb, AppTx } from "@/lib/db";
import * as dbSchema from "@/lib/db/schema";
import {
  requireServiceWorkspaceInTransaction,
  serviceCapabilityForCli,
} from "@/lib/jobs/service";
import { createBillingConsumerRuntime } from "@/modules/billing/infrastructure/consumer-runtime";
import { createBillingIdentityRuntime } from "@/modules/billing/infrastructure/identity-runtime";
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
  workspaceId as asWorkspaceId,
  userId,
  type WorkspaceId,
} from "@/modules/identity/domain/ids";
import { hashCreativeInput } from "../application/creative-service";
import {
  createGenerationRunner,
  createGenerationService,
  type GenerationBillingPort,
  type GenerationRequest,
} from "../application/generation-jobs";
import { deriveStableMediaUploadId } from "../application/media-service";
import type { CreativeTransaction } from "../domain/contracts";
import { appendCreativeAudit } from "./audit";
import { createBrandReferenceImageMaterializer } from "./brand-reference-image-materializer";
import { creativeSqlStatement } from "./drizzle-sql-bridge";
import { createPostgresGenerationAccess } from "./generation-access";
import { createGenerationBillingAdapter } from "./generation-billing-adapter";
import type { CreativeSql } from "./postgres-creative-repository";
import { createPostgresGenerationRepository } from "./postgres-generation-repository";
import {
  PINNED_BRAND_REFERENCE_MODEL_KEY,
  PINNED_BRAND_REFERENCE_MODEL_VERSION,
} from "./providers/brand-image-reference";
import { ReplicateGenerationProvider } from "./providers/replicate-provider";

const migrationPaths = [
  "0000_create_users.sql",
  "0001_sudden_salo.sql",
  "0002_identity_foundation.sql",
  "0003_brand.sql",
  "0005_planning.sql",
  "0006_creative.sql",
  "0010_billing.sql",
  "0013_brand_demo_refresh_admission.sql",
];
const claimFenceFixturePath = fileURLToPath(
  new URL("./creative-claim-fence-test.sql", import.meta.url),
);
const connectionString =
  process.env.TEST_DATABASE_URL_UNPOOLED ?? process.env.TEST_DATABASE_URL;
const enabled = Boolean(connectionString);
const schemaName = `creative_generation_test_${randomUUID().replaceAll("-", "")}`;
let connection: ReturnType<typeof postgres> | undefined;
let appDb: AppDb | undefined;
let brandService: BrandService | undefined;
let schemaCreated = false;

function rows<T>(value: unknown): T[] {
  return Array.isArray(value)
    ? (value as T[])
    : ((value as { rows?: T[] }).rows ?? []);
}

function creativeTransaction(
  tx: AppTx,
  context: WorkspaceContext,
  audit: CreativeTransaction["audit"] = async () => {},
): CreativeTransaction {
  return {
    appTx: tx,
    workspaceContext: context,
    async unsafe<T extends Record<string, unknown>>(
      statement: string,
      values: readonly unknown[] = [],
    ) {
      const result = await tx.execute(creativeSqlStatement(statement, values));
      return rows<T>(result);
    },
    audit,
  };
}

async function withAuthorizedRepeatableRead<T>(
  principal: Actor,
  scopedWorkspaceId: WorkspaceId,
  run: (tx: AppTx, context: WorkspaceContext) => Promise<T>,
) {
  if (!appDb) throw new Error("Dedicated test database was not initialized");
  // Brand capture requires snapshot isolation; the Identity helper still reads and
  // authorizes the live workspace/member on the same underlying transaction.
  const database = {
    transaction<TInner>(callback: (tx: AppTx) => Promise<TInner>) {
      return appDb!.transaction(
        async (rawTx) => {
          const tx = rawTx as AppTx;
          await tx.execute(
            sql.raw("SET TRANSACTION ISOLATION LEVEL REPEATABLE READ"),
          );
          return callback(tx);
        },
        { isolationLevel: "repeatable read" },
      );
    },
  } as unknown as AppDb;
  return withWorkspaceMutationInDb(
    database,
    principal,
    scopedWorkspaceId,
    "member",
    run,
  );
}

function safeTestDatabaseUrl(raw: string) {
  const parsed = new URL(raw);
  const host = parsed.hostname.replace(/^\[|\]$/g, "").toLowerCase();
  const loopback =
    host === "localhost" || host === "127.0.0.1" || host === "::1";
  const databaseName = decodeURIComponent(parsed.pathname.slice(1));
  const productionUrls = [
    process.env.DATABASE_URL,
    process.env.DATABASE_URL_UNPOOLED,
  ].filter((value): value is string => Boolean(value));
  if (
    !loopback ||
    !/^test_[a-z0-9_-]+$/i.test(databaseName) ||
    productionUrls.includes(raw)
  )
    throw new Error(
      "Generation reservation integration requires a dedicated loopback test_* PostgreSQL database distinct from production URLs.",
    );
  return raw;
}

describe.skipIf(!enabled)(
  "Creative Billing approval reservation PostgreSQL integration",
  () => {
    const workspaceId = asWorkspaceId(randomUUID());
    const actorId = randomUUID();
    const workspaceOwnerId = randomUUID();
    const foreignActorId = randomUUID();
    const accountId = randomUUID();
    const linkId = randomUUID();
    const catalogVersion = `generation-test-${randomUUID()}`;
    const actor = {
      userId: userId(actorId),
      clerkUserId: `native-generation-${actorId}`,
      sessionId: `native-generation-session-${actorId}`,
    } as Actor;
    const foreignActor = {
      userId: userId(foreignActorId),
      clerkUserId: `native-generation-${foreignActorId}`,
      sessionId: `native-generation-session-${foreignActorId}`,
    } as Actor;
    let service: ReturnType<typeof createGenerationService>;
    let billingPort: GenerationBillingPort;

    beforeAll(async () => {
      const url = safeTestDatabaseUrl(connectionString as string);
      connection = postgres(url, { max: 1, onnotice: () => {} });
      await connection.unsafe(`CREATE SCHEMA "${schemaName}"`);
      schemaCreated = true;
      await connection.unsafe(`SET search_path TO "${schemaName}"`);
      for (const migration of migrationPaths) {
        const migrationUrl = new URL(
          `../../../../drizzle/${migration}`,
          import.meta.url,
        );
        const source = await readFile(migrationUrl, "utf8");
        // Preserve each migration's constraints while retargeting its explicit
        // public-schema foreign keys into this disposable, isolated test schema.
        const isolatedMigration = source.replaceAll(
          '"public".',
          `"${schemaName}".`,
        );
        await connection.unsafe(isolatedMigration);
      }
      await connection.unsafe(await readFile(claimFenceFixturePath, "utf8"));
      // This legacy reservation fixture has no captured-deletion admission schema.
      // Keep that authority unavailable; canonical0045 tests own affirmative proof.
      await connection.unsafe(`CREATE FUNCTION creative_generated_output_deletion_is_bound(uuid,uuid)
        RETURNS boolean LANGUAGE sql IMMUTABLE AS $$ SELECT false $$`);
      appDb = drizzle(connection, { schema: dbSchema }) as unknown as AppDb;
      const brandDb = drizzle(connection, {
        schema: {
          brandCommandReceipts,
          brandProducts,
          brandProfiles,
          brandPromotions,
          brandRules,
          brandMediaLinks,
        },
      });
      brandService = new BrandService(
        new DrizzleBrandRepository(brandDb as never),
      );
      installBrandCompositionForTests({ service: brandService } as never);

      await connection.unsafe(
        "INSERT INTO users (id,clerk_user_id,email) VALUES ($1,$2,$3),($4,$5,$6),($7,$8,$9)",
        [
          actorId,
          `generation-${actorId}`,
          `generation-${actorId}@example.test`,
          workspaceOwnerId,
          `generation-${workspaceOwnerId}`,
          `generation-${workspaceOwnerId}@example.test`,
          foreignActorId,
          `generation-${foreignActorId}`,
          `generation-${foreignActorId}@example.test`,
        ],
      );
      await connection.begin(async (tx) => {
        await tx.unsafe(
          "INSERT INTO identity_workspaces (id,name,owner_user_id) VALUES ($1,'Creative generation test',$2)",
          [workspaceId, workspaceOwnerId],
        );
        await tx.unsafe(
          "INSERT INTO identity_memberships (workspace_id,user_id) VALUES ($1,$2),($1,$3)",
          [workspaceId, workspaceOwnerId, actorId],
        );
      });
      await connection.unsafe(
        "INSERT INTO billing_accounts (id,owner_actor_id) VALUES ($1,$2)",
        [accountId, workspaceOwnerId],
      );
      await connection.unsafe(
        "INSERT INTO billing_workspace_links (id,account_id,workspace_id,ownership_version,state) VALUES ($1,$2,$3,$4,'active')",
        [linkId, accountId, workspaceId, workspaceOwnerId],
      );
      const action = {
        feature: "creative_generation",
        // This is a synthetic database fixture value. It is not a production price assertion.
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
      await connection.unsafe(
        "INSERT INTO billing_catalog_versions (version,snapshot,source_hash,approved_by,approved_at,enabled_at) VALUES ($1,$2::jsonb,$3,'test-fixture',now(),now())",
        [
          catalogVersion,
          JSON.stringify({
            features: { creative_generation: true },
            generationActions: {
              "creative.static": action,
              "creative.video": action,
            },
          }),
          "test-only-synthetic-catalog",
        ],
      );
      await connection.unsafe(
        "INSERT INTO billing_subscriptions (account_id,provider,status,catalog_version,plan_key,paid_period_start,paid_period_end) VALUES ($1,'test-fixture','active',$2,'test-only',now()-interval '1 day',now()+interval '1 day')",
        [accountId, catalogVersion],
      );
      await connection.unsafe(
        "INSERT INTO billing_credit_lots (account_id,origin_kind,origin_key,grant_period,units,available,reserved,captured,expired,revoked) VALUES ($1,'test_fixture','synthetic-generation-reserve','test-only',100,100,0,0,0,0)",
        [accountId],
      );

      const identity = createBillingIdentityRuntime({
        database: () => appDb as AppDb,
        actor: async () => actor,
      });
      const billing = createBillingConsumerRuntime({
        identity: identity.consumer,
      });
      const repository = createPostgresGenerationRepository({} as never);
      billingPort = createGenerationBillingAdapter(billing);
      service = createGenerationService({
        repository,
        access: createPostgresGenerationAccess({} as never),
        capabilities: {
          resolve: async () => ({
            enabled: true,
            version: "generation-test-cap-v1",
          }),
        },
        billing: billingPort,
      });
    });

    afterAll(async () => {
      resetBrandCompositionForTests();
      const client = connection;
      if (!client) return;
      try {
        if (schemaCreated)
          await client.unsafe(`DROP SCHEMA IF EXISTS "${schemaName}" CASCADE`);
      } finally {
        await client.end({ timeout: 5 });
      }
    });

    async function createQuote() {
      if (!appDb)
        throw new Error("Dedicated test database was not initialized");
      return withAuthorizedRepeatableRead(
        actor,
        workspaceId,
        async (rawTx, context) => {
          const tx = creativeTransaction(rawTx, context);
          const prepared = await service.prepareQuote({
            tx,
            workspaceId,
            actorId,
            request: {
              operation: "image",
              formatKey: "ai",
              modeKey: "ai:image",
              model: "client-test-model",
              prompt: "Native PostgreSQL reservation fixture",
              options: {},
              inspiration: [],
              media: [],
              sets: [],
            },
          });
          const issued = await service.issueQuote(prepared, tx);
          const saved = await service.persistQuote(tx, issued);
          if ("preparationError" in saved)
            throw new Error("Generation quote fixture did not persist.");
          return saved;
        },
      );
    }

    async function createBrandProfile() {
      if (!brandService) throw new Error("Brand fixture was not initialized");
      const profile = await withAuthorizedRepeatableRead(
        actor,
        workspaceId,
        (tx) =>
          brandService!.patchProfile({
            workspaceId,
            actorId,
            idempotencyKey: "91000000-0000-4000-8000-000000000001",
            expectedRevision: 0,
            transaction: tx,
            patch: {
              name: "Acme native Brand",
              sellingMode: "service",
              serviceDescription: "Native test service description",
            },
          }),
      );
      const rules = await withAuthorizedRepeatableRead(
        actor,
        workspaceId,
        (tx) =>
          brandService!.addRule({
            workspaceId,
            actorId,
            idempotencyKey: "91000000-0000-4000-8000-000000000002",
            expectedRevision: profile.committedRevision,
            transaction: tx,
            rule: { kind: "do", text: "Use approved service facts." },
          }),
      );
      return rules.committedRevision;
    }

    async function createBrandQuote(brandRevision: number) {
      return withAuthorizedRepeatableRead(
        actor,
        workspaceId,
        async (rawTx, context) => {
          const tx = creativeTransaction(rawTx, context);
          const prepared = await service.prepareQuote({
            tx,
            workspaceId,
            actorId,
            idempotencyKey: "native-brand-generation-preparation-001",
            request: {
              operation: "image",
              formatKey: "ai",
              modeKey: "ai:image",
              model: "client-test-model",
              prompt: "Use the authorized Brand snapshot",
              options: {},
              brandRef: { id: workspaceId, version: String(brandRevision) },
              inspiration: [],
              media: [],
              sets: [],
            },
          });
          const issued = await service.issueQuote(prepared, tx);
          const saved = await service.persistQuote(tx, issued);
          if ("preparationError" in saved)
            throw new Error("Brand generation quote fixture did not persist.");
          return saved;
        },
      );
    }

    async function approve(
      quoteId: string,
      idempotencyKey: string,
      principal: Actor = actor,
      audit: CreativeTransaction["audit"] = async () => {},
    ) {
      if (!appDb)
        throw new Error("Dedicated test database was not initialized");
      return withAuthorizedRepeatableRead(
        principal,
        workspaceId,
        (rawTx, context) =>
          service.approve({
            tx: creativeTransaction(rawTx, context, audit),
            workspaceId,
            actorId: principal.userId,
            quoteId,
            approved: true,
            idempotencyKey,
          }),
      );
    }

    it("rejects authorized AI-video image and exact set references before Billing quote or approval effects", async () => {
      if (!connection)
        throw new Error("Dedicated PostgreSQL test database is unavailable");
      const imageId = randomUUID();
      const setId = randomUUID();
      // Controlled ready metadata, not upload/decoder proof. Actual workspace
      // authorization, exact-set resolution, quote service and Billing run below.
      await connection.unsafe(
        `INSERT INTO creative_media(id,workspace_id,created_by,object_key,storage_version,context,declared_bytes,byte_size,mime,checksum_sha256,width,height,status,upload_state,quota_state,expires_at)
         VALUES($1,$2,$3,$4,'video-reference-v1','ai_reference',1,1,'image/png',$5,1,1,'ready','complete','committed',now()+interval '1 day')`,
        [
          imageId,
          workspaceId,
          actorId,
          `fixture/private/${imageId}`,
          "a".repeat(64),
        ],
      );
      await connection.unsafe(
        "INSERT INTO creative_sets(id,workspace_id,created_by,name,media_type) VALUES($1,$2,$3,'Video references','image')",
        [setId, workspaceId, actorId],
      );
      await connection.unsafe(
        "INSERT INTO creative_set_members(workspace_id,set_id,media_id,media_version,position) VALUES($1,$2,$3,1,0)",
        [workspaceId, setId, imageId],
      );
      const client = connection;
      const counts = () =>
        client.unsafe(
          `SELECT
        (SELECT count(*) FROM creative_quotes WHERE workspace_id=$1)::int AS quotes,
        (SELECT count(*) FROM billing_quotes WHERE workspace_id=$1::uuid::text)::int AS billing_quotes,
        (SELECT count(*) FROM billing_operations WHERE workspace_id=$1::uuid::text)::int AS operations,
        (SELECT count(*) FROM creative_jobs WHERE workspace_id=$1)::int AS jobs,
        (SELECT count(*) FROM creative_outbox WHERE workspace_id=$1)::int AS outbox`,
          [workspaceId],
        );
      const before = await counts();
      const media = [{ assetId: imageId, version: 1 }];
      const set = { setId, version: 1, members: media };
      for (const sources of [
        { media, sets: [] },
        { media: [], sets: [set] },
      ]) {
        await expect(
          withAuthorizedRepeatableRead(
            actor,
            workspaceId,
            async (rawTx, context) => {
              const tx = creativeTransaction(rawTx, context);
              const prepared = await service.prepareQuote({
                tx,
                workspaceId,
                actorId,
                request: {
                  operation: "video",
                  formatKey: "ai",
                  modeKey: "ai:video",
                  model: "replicate-video",
                  prompt: "Animate this exact private reference",
                  options: {},
                  inspiration: [],
                  ...sources,
                },
              });
              const issued = await service.issueQuote(prepared, tx);
              return service.persistQuote(tx, issued);
            },
          ),
        ).rejects.toThrow(/video.*references/i);
      }
      expect(await counts()).toEqual(before);

      // Historical producer fixture: real access resolves exact sources and real
      // Billing binds their hash. Bypass only the NEW pre-quote support guard to
      // represent a quote already issued by the old release, not a current route.
      const historical = await withAuthorizedRepeatableRead(
        actor,
        workspaceId,
        async (rawTx, context) => {
          const tx = creativeTransaction(rawTx, context);
          const request: GenerationRequest = {
            operation: "video",
            formatKey: "ai",
            modeKey: "ai:video",
            model: "replicate-video",
            prompt: "Historical private input",
            options: {},
            inspiration: [],
            media,
            sets: [],
          };
          const resolved = await createPostgresGenerationAccess(
            {} as never,
          ).resolveAndAuthorize({ tx, workspaceId, actorId, request });
          const snapshot = {
            ...resolved.canonicalInput,
            references: resolved.authorizedSources,
          };
          const prepared = {
            workspaceId,
            actorId,
            request,
            snapshot,
            inputHash: hashCreativeInput(snapshot),
            capabilityVersion: "generation-test-cap-v1",
          };
          const billingQuote = await billingPort.quote({
            tx,
            ...prepared,
            operation: "video",
          });
          const saved = await service.persistQuote(tx, {
            prepared,
            billingQuote,
          });
          if ("preparationError" in saved)
            throw new Error("Historical video quote did not persist");
          return saved;
        },
      );
      const beforeApproval = await counts();
      await expect(
        approve(historical.quoteId, "historical-video-references"),
      ).rejects.toThrow(/video.*references/i);
      expect(await counts()).toEqual(beforeApproval);
    });

    it("commits a real Brand capture through public Billing and Creative, then safely replays", async () => {
      if (!connection)
        throw new Error("Dedicated PostgreSQL test database is unavailable");
      const brandRevision = await createBrandProfile();
      const quote = await createBrandQuote(brandRevision);
      const approvalKey = "native-reserve-approval-a";
      const first = await approve(quote.quoteId, approvalKey);
      // Treat the response as lost after the transaction has committed, then retry the same request.
      const replay = await approve(quote.quoteId, approvalKey);
      expect(replay).toMatchObject({ jobId: first.jobId, reused: true });

      const operations = await connection.unsafe(
        "SELECT id,state,quote_id FROM billing_operations WHERE workspace_id=$1 AND action='creative.static'",
        [workspaceId],
      );
      const jobs = await connection.unsafe(
        "SELECT id,reservation_id,execution_state,settlement_state FROM creative_jobs WHERE workspace_id=$1 AND quote_id=$2",
        [workspaceId, quote.quoteId],
      );
      const outbox = await connection.unsafe(
        "SELECT kind FROM creative_outbox WHERE workspace_id=$1 AND job_id=$2 ORDER BY kind",
        [workspaceId, first.jobId],
      );
      const lot = await connection.unsafe(
        "SELECT available,reserved FROM billing_credit_lots WHERE account_id=$1",
        [accountId],
      );
      expect(operations).toHaveLength(1);
      expect(operations[0]).toMatchObject({
        state: "reserved",
        quote_id: expect.any(String),
      });
      expect(jobs).toEqual([
        expect.objectContaining({
          id: first.jobId,
          reservation_id: operations[0]?.id,
          execution_state: "queued",
          settlement_state: "reserved",
        }),
      ]);
      expect(outbox).toEqual([{ kind: "dispatch" }]);
      expect(lot).toEqual([
        expect.objectContaining({ available: "93", reserved: "7" }),
      ]);

      const persisted = await connection.unsafe(
        `SELECT q.input_snapshot AS quote_snapshot,q.input_hash AS quote_hash,
                q.capability_version,p.input_snapshot AS preparation_snapshot,
                p.input_hash AS preparation_hash,p.status
           FROM creative_quotes q
           JOIN creative_brand_preparations p
             ON p.workspace_id=q.workspace_id AND p.id=q.brand_preparation_id
          WHERE q.id=$1`,
        [quote.quoteId],
      );
      const savedJob = await connection.unsafe(
        "SELECT input_snapshot,input_hash FROM creative_jobs WHERE workspace_id=$1 AND quote_id=$2",
        [workspaceId, quote.quoteId],
      );
      const savedJobRow = savedJob[0];
      if (!savedJobRow)
        throw new Error("Approved generation job was not persisted.");
      const brandSnapshot = (
        savedJobRow.input_snapshot as Record<string, unknown>
      ).references as Record<string, unknown>;
      const snapshot = brandSnapshot.brand as Record<string, unknown>;
      expect(persisted).toEqual([
        expect.objectContaining({
          quote_hash: quote.inputHash,
          preparation_hash: quote.inputHash,
          capability_version: "generation-test-cap-v1",
          status: "quoted",
          quote_snapshot: savedJobRow.input_snapshot,
          preparation_snapshot: savedJobRow.input_snapshot,
        }),
      ]);
      expect(savedJobRow.input_hash).toBe(quote.inputHash);
      expect(snapshot).toMatchObject({
        knowledgeRevision: brandRevision,
        facts: {
          fields: { name: { value: "Acme native Brand" } },
        },
        sellingMode: "service",
        selectedMode: {
          mode: "service",
          description: { value: "Native test service description" },
        },
      });
      expect(snapshot.rules).toContainEqual(
        expect.objectContaining({
          kind: "do",
          text: "Use approved service facts.",
        }),
      );
      expect(snapshot.contentHash).toMatch(/^[0-9a-f]{64}$/);

      await withAuthorizedRepeatableRead(actor, workspaceId, (tx) =>
        brandService!.patchProfile({
          workspaceId,
          actorId,
          idempotencyKey: "91000000-0000-4000-8000-000000000003",
          expectedRevision: brandRevision,
          transaction: tx,
          patch: { name: "Acme edited after quote" },
        }),
      );
      const currentBrand = await brandService!.getProfile(workspaceId);
      expect(currentBrand.fields.name?.value).toBe("Acme edited after quote");
      const immutableJob = await connection.unsafe(
        "SELECT input_snapshot FROM creative_jobs WHERE workspace_id=$1 AND quote_id=$2",
        [workspaceId, quote.quoteId],
      );
      expect(immutableJob[0]?.input_snapshot).toEqual(
        savedJob[0]?.input_snapshot,
      );
    });

    it("rolls back Billing reservation, job, dispatch and audit together when the final audit append fails", async () => {
      if (!connection)
        throw new Error("Dedicated PostgreSQL test database is unavailable");
      const quote = await createQuote();
      await expect(
        approve(
          quote.quoteId,
          "native-reserve-approval-b",
          actor,
          async (event) => {
            if (event.action === "job.reserved")
              throw new Error("synthetic audit failure");
          },
        ),
      ).rejects.toThrow("synthetic audit failure");

      const operations = await connection.unsafe(
        "SELECT id FROM billing_operations WHERE quote_id IN (SELECT billing_quote_id::uuid FROM creative_quotes WHERE id=$1)",
        [quote.quoteId],
      );
      const jobs = await connection.unsafe(
        "SELECT id FROM creative_jobs WHERE workspace_id=$1 AND quote_id=$2",
        [workspaceId, quote.quoteId],
      );
      const outbox = await connection.unsafe(
        "SELECT id FROM creative_outbox WHERE workspace_id=$1 AND job_id IN (SELECT id FROM creative_jobs WHERE quote_id=$2)",
        [workspaceId, quote.quoteId],
      );
      const lot = await connection.unsafe(
        "SELECT available,reserved FROM billing_credit_lots WHERE account_id=$1",
        [accountId],
      );
      expect(operations).toEqual([]);
      expect(jobs).toEqual([]);
      expect(outbox).toEqual([]);
      expect(lot).toEqual([
        expect.objectContaining({ available: "93", reserved: "7" }),
      ]);
    });

    it("rejects foreign and revoked members before Billing can reserve", async () => {
      if (!connection)
        throw new Error("Dedicated PostgreSQL test database is unavailable");
      const quote = await createQuote();
      await expect(
        approve(quote.quoteId, "native-reserve-foreign", foreignActor),
      ).rejects.toThrow();

      await connection.unsafe(
        "DELETE FROM identity_memberships WHERE workspace_id=$1 AND user_id=$2",
        [workspaceId, actorId],
      );
      await expect(
        approve(quote.quoteId, "native-reserve-revoked", actor),
      ).rejects.toThrow();

      const operations = await connection.unsafe(
        "SELECT id FROM billing_operations WHERE workspace_id=$1 AND action='creative.static'",
        [workspaceId],
      );
      const jobs = await connection.unsafe(
        "SELECT id FROM creative_jobs WHERE workspace_id=$1 AND quote_id=$2",
        [workspaceId, quote.quoteId],
      );
      expect(operations).toHaveLength(1);
      expect(jobs).toEqual([]);
      await connection.unsafe(
        "INSERT INTO identity_memberships (workspace_id,user_id) VALUES ($1,$2)",
        [workspaceId, actorId],
      );
    });

    it("rejects an expired Creative quote before public Billing reservation", async () => {
      if (!connection)
        throw new Error("Dedicated PostgreSQL test database is unavailable");
      const quote = await createQuote();
      await connection.unsafe(
        "UPDATE creative_quotes SET expires_at=now()-interval '1 second' WHERE id=$1",
        [quote.quoteId],
      );
      await expect(
        approve(quote.quoteId, "native-reserve-expired"),
      ).rejects.toThrow("Quote has expired.");

      const operations = await connection.unsafe(
        "SELECT id FROM billing_operations WHERE workspace_id=$1 AND action='creative.static'",
        [workspaceId],
      );
      const jobs = await connection.unsafe(
        "SELECT id FROM creative_jobs WHERE workspace_id=$1 AND quote_id=$2",
        [workspaceId, quote.quoteId],
      );
      expect(operations).toHaveLength(1);
      expect(jobs).toEqual([]);
    });

    it("dispatches an authorized captured image through real preparation and worker persistence without persisting private bytes", async () => {
      if (!connection || !appDb || !brandService)
        throw new Error("Native fixture unavailable");
      vi.stubEnv(
        "INTERNAL_JOB_TOKEN",
        "native-brand-image-worker-token-more-than-32-chars",
      );
      vi.stubEnv("INTERNAL_JOB_SCOPES", "creative.jobs.run");
      try {
        const capability = serviceCapabilityForCli("creative.jobs.run");
        const imageId = deriveStableMediaUploadId(
          workspaceId,
          actorId,
          randomUUID(),
        );
        const bytes = Buffer.from(
          "iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mP8/x8AAwMCAO+aE2kAAAAASUVORK5CYII=",
          "base64",
        );
        const checksum = createHash("sha256").update(bytes).digest("hex");
        const profile = await brandService.getProfile(workspaceId);
        const [storedProfile] = await connection.unsafe<{ id: string }[]>(
          "SELECT id FROM brand_profiles WHERE workspace_id=$1",
          [workspaceId],
        );
        if (!storedProfile) throw new Error("Expected existing Brand fixture");
        // Controlled producer output, not upload/decoder acceptance. Capture and consumer work below are real.
        await connection.unsafe(
          `INSERT INTO creative_media(id,workspace_id,created_by,object_key,storage_version,context,declared_bytes,byte_size,mime,checksum_sha256,width,height,status,upload_state,quota_state,expires_at)
           VALUES($1,$2,$3,$4,'native-reference-v1','custom',$5,$5,'image/png',$6,1,1,'ready','complete','committed',now()+interval '1 day')`,
          [
            imageId,
            workspaceId,
            actorId,
            `fixture/private/${imageId}`,
            bytes.length,
            checksum,
          ],
        );
        await connection.unsafe(
          `INSERT INTO brand_media_links(workspace_id,profile_id,asset_id,asset_version,usage,ordinal)
           VALUES($1,$2,$3,'1','general_photo',0)`,
          [workspaceId, storedProfile.id, imageId],
        );
        const auditTx = (tx: AppTx, context: WorkspaceContext) =>
          creativeTransaction(tx, context, (event) =>
            appendCreativeAudit(tx, {
              ...event,
              workspaceId: context.workspaceId,
              actorId: context.actor.userId,
            }),
          );
        const workerSql: CreativeSql = {
          async unsafe<T extends Record<string, unknown>>(
            statement: string,
            values: readonly unknown[] = [],
          ) {
            return rows<T>(
              await appDb!.execute(creativeSqlStatement(statement, values)),
            );
          },
          begin: (run) =>
            appDb!.transaction((tx) =>
              run(auditTx(tx, { workspaceId, actor, role: "member" })),
            ),
          withServiceWorkspace: (scope, initiator, run) =>
            appDb!.transaction(async (tx) => {
              const context = await requireServiceWorkspaceInTransaction(
                tx,
                capability,
                { workspaceId: scope, initiatorUserId: initiator },
                "member",
              );
              expect(initiator).toBe(actorId);
              return run(
                auditTx(tx, {
                  workspaceId: context.workspaceId,
                  actor,
                  role: context.role,
                }),
              );
            }),
        };
        const readImmutable = vi.fn(async () => new Uint8Array(bytes));
        const imageMaterializer = createBrandReferenceImageMaterializer({
          sql: workerSql,
          storage: { readImmutable },
          probe: {
            inspect: async () => ({
              kind: "image",
              mime: "image/png",
              width: 1,
              height: 1,
            }),
          },
        });
        const referenceImages = {
          canPrepare: imageMaterializer.canPrepare,
          materialize: (command: { jobId: string; leaseToken: string }) =>
            imageMaterializer.materialize({ ...command, capability }),
        };
        const billingIdentity = createBillingIdentityRuntime({
          database: () => appDb!,
          actor: async () => actor,
        });
        const billing = createGenerationBillingAdapter(
          createBillingConsumerRuntime({ identity: billingIdentity.consumer }),
        );
        const repository = createPostgresGenerationRepository(workerSql);
        const access = createPostgresGenerationAccess(workerSql);
        const imageService = createGenerationService({
          repository,
          access,
          billing,
          referenceImages,
          capabilities: {
            resolve: async () => ({
              enabled: true,
              version: PINNED_BRAND_REFERENCE_MODEL_VERSION,
            }),
          },
        });
        const quote = await withAuthorizedRepeatableRead(
          actor,
          workspaceId,
          async (tx, context) => {
            const bound = auditTx(tx, context);
            const prepared = await imageService.prepareQuote({
              tx: bound,
              workspaceId,
              actorId,
              idempotencyKey: randomUUID(),
              request: {
                operation: "image",
                formatKey: "ai",
                modeKey: "ai:image",
                model: PINNED_BRAND_REFERENCE_MODEL_KEY,
                prompt: "Show the approved product reference.",
                options: { aspectRatio: "16:9", seed: 7 },
                brandRef: {
                  id: workspaceId,
                  version: String(profile.revision),
                },
                inspiration: [],
                media: [],
                sets: [],
              },
            });
            const issued = await imageService.issueQuote(prepared, bound);
            const persisted = await imageService.persistQuote(bound, issued);
            if ("preparationError" in persisted)
              throw new Error("Image preparation not persisted");
            return persisted;
          },
        );
        const approved = await withAuthorizedRepeatableRead(
          actor,
          workspaceId,
          (tx, context) =>
            imageService.approve({
              tx: auditTx(tx, context),
              workspaceId,
              actorId,
              quoteId: quote.quoteId,
              approved: true,
              idempotencyKey: randomUUID(),
            }),
        );
        const jobId = approved.jobId;
        const [before] = await connection.unsafe<
          {
            input_snapshot: Record<string, unknown>;
            input_hash: string;
            capability_version: string;
          }[]
        >(
          "SELECT j.input_snapshot,j.input_hash,q.capability_version FROM creative_jobs j JOIN creative_quotes q ON q.workspace_id=j.workspace_id AND q.id=j.quote_id WHERE j.id=$1",
          [jobId],
        );
        expect(before.capability_version).toBe(
          PINNED_BRAND_REFERENCE_MODEL_VERSION,
        );
        expect(JSON.stringify(before.input_snapshot)).not.toContain(
          "data:image/",
        );
        const transport = vi.fn<typeof fetch>(
          async () =>
            new Response(
              JSON.stringify({
                id: "native-reference-prediction",
                status: "starting",
              }),
              { headers: { "content-type": "application/json" } },
            ),
        );
        const provider = new ReplicateGenerationProvider({
          apiToken: "controlled-native-test-token",
          manualUncertaintyReconciliation: true,
          models: [
            {
              key: PINNED_BRAND_REFERENCE_MODEL_KEY,
              version: PINNED_BRAND_REFERENCE_MODEL_VERSION,
              operation: "image",
              allowBrandReference: true,
              allowedOptionKeys: ["aspect_ratio", "seed"],
            },
          ],
          fetch: transport,
        });
        const quotaId = randomUUID();
        // Output capacity is an explicit controlled boundary; this does not claim Pilot settlement.
        const runner = createGenerationRunner({
          repository: {
            ...repository,
            getDueWork: async (limit) =>
              (await repository.getDueWork(20))
                .filter((work) => work.jobId === jobId)
                .slice(0, limit),
          },
          access,
          billing,
          referenceImages,
          outputQuota: {
            lookup: async () => ({ state: "held", reservationId: quotaId }),
            reserve: async () => ({ id: quotaId }),
            commit: async () => {},
            release: async () => {},
          },
          providerFor: () => provider,
          materializer: {
            verifyAndStore: async () => {
              throw new Error("Provider output is not complete");
            },
          },
        });
        await runner.runBatch(1);
        expect(transport).toHaveBeenCalledTimes(1);
        expect(readImmutable).toHaveBeenCalledTimes(1);
        const submitted = JSON.parse(
          String(transport.mock.calls[0]?.[1]?.body),
        );
        expect(submitted.version).toBe(PINNED_BRAND_REFERENCE_MODEL_VERSION);
        expect(submitted.input.input_image).toBe(
          `data:image/png;base64,${bytes.toString("base64")}`,
        );
        expect(submitted.input.aspect_ratio).toBe("16:9");
        expect(submitted.input.seed).toBe(7);
        expect(submitted.input.prompt).toContain(profile.fields.name?.value);
        const [after] = await connection.unsafe<
          {
            input_snapshot: Record<string, unknown>;
            input_hash: string;
            execution_state: string;
            output_quota_bytes: string;
          }[]
        >(
          "SELECT input_snapshot,input_hash,execution_state,output_quota_bytes::text FROM creative_jobs WHERE id=$1",
          [jobId],
        );
        expect(after.input_snapshot).toEqual(before.input_snapshot);
        expect(after.input_hash).toBe(before.input_hash);
        expect(after.execution_state).toBe("running");
        expect(after.output_quota_bytes).toBe("10485760");
        expect(JSON.stringify(after.input_snapshot)).not.toContain(
          "data:image/",
        );
        expect(JSON.stringify(after.input_snapshot)).not.toContain(
          "fixture/private/",
        );
      } finally {
        vi.unstubAllEnvs();
      }
    });
  },
);
