import { createHash, randomUUID } from "node:crypto";
import { readFileSync } from "node:fs";
import { drizzle } from "drizzle-orm/postgres-js";
import postgres from "postgres";
import { afterAll, beforeAll, describe, expect, it, vi } from "vitest";
import { withWorkspaceMutationInDb } from "@/lib/auth/workspace";
import type { AppDb, AppTx } from "@/lib/db";
import * as schema from "@/lib/db/schema";
import {
  requireServiceWorkspaceInTransaction,
  type ServiceWorkspaceContext,
  serviceCapabilityForCli,
} from "@/lib/jobs/service";
import {
  openResearchFixture,
  type ResearchFixture,
} from "@/modules/intelligence/infrastructure/pilot-research-protocol.test-fixture";
import type { KeyringPort } from "@/modules/publishing/application/ports";
import { createAdvertisingCredentialReference } from "@/modules/publishing/infrastructure/advertising-credential-reference";
import { createCredentialVault } from "@/modules/publishing/infrastructure/credential-vault";
import { sha256, stableJson } from "../application/operations";
import { createPerformanceConnectionLookup } from "../application/performance-lookup";
import type { ProviderDispatchStep } from "../domain/provider";
import {
  retainOriginalDispatchResultInTransaction,
  retainOriginalOperationDispatchInTransaction,
  retainOriginalPauseDispatchInTransaction,
} from "./dispatch-terminal-repository";
import { createMetaProvider } from "./meta-provider";
import {
  createMetaStopProvider,
  type VerifiedMetaStopTarget,
} from "./meta-stop-provider";
import {
  claimAdvertisingOperation,
  finishAdvertisingOperation,
  recordAdvertisingStepResult,
  reserveAdvertisingStep,
} from "./operations-repository";
import { createAdvertisingCampaignWithPilotInTransaction } from "./pilot-campaign-lifecycle";
import {
  beginRemoteStopObservationInTransaction,
  beginRemoteStopOwnerObservationInTransaction,
  getRemoteAdvertisingStopForOwnerInTransaction,
  retainRemoteStopObservationInTransaction,
  retainRemoteStopOwnerObservationInTransaction,
} from "./remote-stop-observations";
import {
  claimRemoteAdvertisingStopInTransaction,
  claimRemoteAdvertisingStopOwnerReadInTransaction,
  confirmRemoteAdvertisingStopInTransaction,
  loadRemoteAdvertisingStopForOwnerInTransaction,
  storeRemoteAdvertisingStopReviewInTransaction,
} from "./remote-stop-repository";

import { createRemoteAdvertisingStopRuntime } from "./remote-stop-runtime";
import { cancelLocalAdvertisingInTransaction } from "./stopping-repository";

const mounted = vi.hoisted(() => ({ actor: vi.fn(), runtime: vi.fn() }));
vi.mock("@/lib/auth/actor", async (original) => ({
  ...(await original<typeof import("@/lib/auth/actor")>()),
  requireActor: mounted.actor,
}));
vi.mock("./remote-stop-runtime", async (original) => ({
  ...(await original<typeof import("./remote-stop-runtime")>()),
  configuredRemoteAdvertisingStopRuntime: mounted.runtime,
}));

import { POST as mountedConfirm } from "@/app/api/advertising/[workspaceId]/campaigns/[campaignId]/remote-stop/confirm/route";
import { POST as mountedReconcile } from "@/app/api/advertising/[workspaceId]/campaigns/[campaignId]/remote-stop/reconcile/route";
import { POST as mountedReview } from "@/app/api/advertising/[workspaceId]/campaigns/[campaignId]/remote-stop/review/route";
import { GET as mountedStatus } from "@/app/api/advertising/[workspaceId]/campaigns/[campaignId]/remote-stop/route";
import { POST as mountedWorker } from "@/app/api/internal/jobs/advertising/run/route";
import { createCreativeAssetPort } from "@/modules/creative/infrastructure/creative-asset";
import { createAdvertisingRunnerRepository } from "../application/server-composition";

const url = process.env.ADVERTISING_STOP_TEST_DATABASE_URL;
if (process.env.ADVERTISING_STOP_NATIVE_REQUIRED === "true" && !url)
  throw new Error("ADVERTISING_STOP_TEST_DATABASE_URL_required");
const keys: KeyringPort = {
  getKey: async (id) =>
    id === "stop31-v1" ? new Uint8Array(32).fill(43) : null,
};
type Owner = Awaited<ReturnType<ResearchFixture["ownerFixture"]>>;

describe.skipIf(!url)(
  "Advertising dedicated remote stop original transport and current state native kernel",
  () => {
    let h: ResearchFixture;
    let other: ReturnType<typeof postgres>, dbB: AppDb;
    beforeAll(async () => {
      if (!url) throw new Error("owned_stop_database_required");
      h = await openResearchFixture(url);
      const candidate = process.env.ADVERTISING_STOP31_CANDIDATE_SQL_PATH;
      if (candidate) {
        const expected = process.env.ADVERTISING_STOP31_CANDIDATE_SHA256;
        const source = readFileSync(candidate, "utf8");
        if (
          !expected ||
          createHash("sha256").update(source).digest("hex") !== expected
        )
          throw new Error("explicit_owned_candidate_hash_required");
        const [existing] =
          await h.client`SELECT to_regclass(${h.namespace + ".advertising_stop_intents"}) AS relation`;
        if (existing.relation)
          throw new Error("candidate_must_not_replace_registered_stop_schema");
        await h.client.begin(async (tx) => {
          await tx.unsafe(source.replaceAll("public.", `"${h.namespace}".`));
        });
        console.info("UNREGISTERED_STOP31_PROTOTYPE", expected);
      }
      vi.stubEnv(
        "INTERNAL_JOB_TOKEN",
        "owned-native-stop31-token-000000000000000000000",
      );
      vi.stubEnv(
        "INTERNAL_JOB_SCOPES",
        "advertising.jobs.run,intelligence.jobs.run",
      );
      other = postgres(url, {
        max: 1,
        prepare: false,
        connection: {
          search_path: `${h.namespace},public`,
          application_name: "stop31-native-second",
        },
        onnotice: () => {},
      });
      dbB = drizzle(other, { schema }) as unknown as AppDb;
      vi.stubGlobal("fetch", () => {
        throw new Error("unmocked_provider_network_forbidden");
      });
    }, 120000);
    afterAll(async () => {
      if (other) await other.end();
      if (h) await h.close();
      vi.unstubAllGlobals();
      vi.unstubAllEnvs();
    });
    const cap = () => serviceCapabilityForCli("advertising.jobs.run");
    const ownerTx = <T>(
      f: Owner,
      run: Parameters<typeof withWorkspaceMutationInDb<T>>[4],
      database: AppDb = h.db,
    ) =>
      withWorkspaceMutationInDb(
        database,
        f.owner.actor,
        f.workspaceId,
        "owner",
        run,
      );
    const service = <T>(
      f: Owner,
      run: (tx: AppTx, ctx: ServiceWorkspaceContext) => Promise<T>,
    ) =>
      h.db.transaction(async (tx) =>
        run(
          tx,
          await requireServiceWorkspaceInTransaction(
            tx,
            cap(),
            {
              workspaceId: f.workspaceId,
              initiatorUserId: f.owner.actor.userId,
            },
            "owner",
          ),
        ),
      );
    const references = () =>
      createAdvertisingCredentialReference({ keyring: keys });
    async function fixture(
      state: "connected" | "error" = "connected",
      pauseUnknown = false,
    ) {
      const remoteAccount = BigInt(
          "0x" + randomUUID().replaceAll("-", ""),
        ).toString(),
        remoteCampaign = BigInt(
          "0x" + randomUUID().replaceAll("-", ""),
        ).toString();
      const f = await h.ownerFixture({ includeAdvertising: true }),
        connection = randomUUID(),
        account = randomUUID(),
        review = randomUUID(),
        operation = randomUUID();
      const credentialBinding = {
        provider: "meta",
        purpose: "advertising" as const,
        subjectRef: `opaque-original-stop-${randomUUID()}`,
      };
      const credential = await ownerTx(f, (tx) =>
        createCredentialVault(keys, {
          activeKeyId: "stop31-v1",
        }).withAuthorizedTransaction(
          tx,
          f.owner.actor,
          f.workspaceId,
          "owner",
          ({ vault }) =>
            vault.store(credentialBinding, {
              accessToken: "controlled-stop31-management-token",
              refreshToken: "never-export-this-refresh",
              scopes: ["ads_read", "ads_management"],
              expiresAt: null,
            }),
        ),
      );
      await h.client`INSERT INTO advertising_connections(id,workspace_id,provider,provider_connection_subject,secret_ref,state) VALUES(${connection},${f.workspaceId},'meta',${randomUUID()},${credential.credentialRef},'connected')`;
      await h.client`INSERT INTO advertising_accounts(id,workspace_id,connection_id,provider,external_account_id,name,currency,minor_unit_exponent,provider_timezone,state,verified_at) VALUES(${account},${f.workspaceId},${connection},'meta',${"act_" + remoteAccount},'Controlled stop account','USD',2,'UTC','connected',clock_timestamp())`;
      const { id: campaign } = await ownerTx(f, (tx, current) =>
        createAdvertisingCampaignWithPilotInTransaction(
          tx,
          current,
          randomUUID(),
          { name: "Controlled campaign", accountId: account },
        ),
      );
      await h.client`UPDATE advertising_campaigns SET lifecycle='submitting' WHERE workspace_id=${f.workspaceId} AND id=${campaign}`;
      const request: ProviderDispatchStep = {
        ordinal: 0,
        kind: "campaign",
        method: "POST",
        path: `act_${remoteAccount}/campaigns`,
        body: { status: "PAUSED" },
        providerKey: `campaign:${campaign}`,
        localId: campaign,
      };
      const requestHash = sha256(stableJson(request));
      await h.client`INSERT INTO advertising_reviews(id,workspace_id,campaign_id,actor_id,campaign_revision,canonical_snapshot,snapshot_hash,dependency_versions,expires_at,consumed_at) VALUES(${review},${f.workspaceId},${campaign},${f.owner.actor.userId},1,'{}',${"a".repeat(64)},${JSON.stringify({ advertisingExecution: { accountRevision: 1, connectionRevision: 1 } })}::jsonb,clock_timestamp()+interval '10 minutes',clock_timestamp())`;
      await h.client`INSERT INTO advertising_operations(id,workspace_id,campaign_id,review_id,actor_id,request_key,request_hash,snapshot,snapshot_hash,account_revision,connection_revision,state) VALUES(${operation},${f.workspaceId},${campaign},${review},${f.owner.actor.userId},${randomUUID()},${"b".repeat(64)},'{}',${"a".repeat(64)},1,1,'queued')`;
      await h.client`INSERT INTO advertising_operation_steps(workspace_id,operation_id,ordinal,kind,stable_provider_key,request_hash,request,state,fence) VALUES(${f.workspaceId},${operation},0,'campaign',${request.providerKey},${requestHash},${JSON.stringify(request)}::jsonb,'prepared',1)`;
      let remoteStatus: "PAUSED" | "ACTIVE" = "PAUSED";
      let creationBarrier: (() => Promise<void>) | null = null;
      let pauseFailure: "none" | "response" | "transport" = pauseUnknown
        ? "response"
        : "none";
      const calls: Array<{ path: string; method: string; body: string }> = [];
      const transport = async (url: URL | string, options?: RequestInit) => {
        const parsed = new URL(String(url)),
          method = options?.method ?? "GET",
          body = String(options?.body ?? "");
        calls.push({ path: parsed.pathname, method, body });
        if (
          method === "POST" &&
          parsed.pathname === `/v26.0/act_${remoteAccount}/campaigns`
        ) {
          if (creationBarrier) await creationBarrier();
          return Response.json({ id: remoteCampaign });
        }
        if (method === "GET" && parsed.pathname === `/v26.0/${remoteCampaign}`)
          return Response.json({
            id: remoteCampaign,
            account_id: remoteAccount,
            status: remoteStatus,
            configured_status: remoteStatus,
          });
        if (
          method === "POST" &&
          parsed.pathname === `/v26.0/${remoteCampaign}`
        ) {
          const status = new URLSearchParams(body).get("status");
          if (status !== "PAUSED" && status !== "ACTIVE")
            throw new Error("unconfigured_controlled_status");
          // A lost transport never reaches the provider; a lost response applies
          // the status and then drops only its acknowledgement.
          if (status === "PAUSED" && pauseFailure === "transport")
            throw new Error("controlled lost original transport");
          remoteStatus = status;
          if (status === "PAUSED" && pauseFailure === "response")
            return Response.json(
              { error: "controlled lost original response" },
              { status: 503 },
            );
          return Response.json({ success: true });
        }
        throw new Error("unconfigured_controlled_Meta_request");
      };
      const originalProvider = createMetaProvider(
        { appId: "controlled-app", appSecret: "controlled-secret" },
        transport,
      );
      const claimed = await service(f, (tx) =>
        claimAdvertisingOperation(tx, {
          workspaceId: f.workspaceId,
          operationId: operation,
          workerId: "original-worker",
          now: new Date(),
          leaseMs: 60000,
        }),
      );
      if (!claimed) throw new Error("genuine_original_claim_required");
      const original = await service(f, async (tx, ctx) => {
        await reserveAdvertisingStep(tx, {
          workspaceId: f.workspaceId,
          operationId: operation,
          actorId: f.owner.actor.userId,
          ordinal: 0,
          workerId: "original-worker",
          fence: claimed.operation.fence,
          now: new Date(),
        });
        return retainOriginalOperationDispatchInTransaction(tx, ctx.service, {
          workspaceId: f.workspaceId,
          operationId: operation,
          ordinal: 0,
          workerId: "original-worker",
          fence: claimed.operation.fence,
        });
      });
      // Controlled queued historical command, then REAL claim/reserve/adapter/
      // original-response/audit kernels. This does not claim live launch admission.
      const originalCredential = await service(f, (tx, ctx) =>
        references().readForService({
          tx,
          context: ctx,
          credentialRef: credential.credentialRef,
        }),
      );
      if (!originalCredential)
        throw new Error("actual_original_management_credential_required");
      const result = await originalProvider.dispatchStep(
        originalCredential.accessToken,
        request,
        new Map(),
        undefined,
        new AbortController().signal,
      );
      await h.db.transaction((tx) =>
        retainOriginalDispatchResultInTransaction(tx, cap(), original, result),
      );
      await service(f, (tx) =>
        recordAdvertisingStepResult(tx, {
          workspaceId: f.workspaceId,
          operationId: operation,
          ordinal: 0,
          workerId: "original-worker",
          fence: claimed.operation.fence,
          result,
          now: new Date(),
        }),
      );
      await service(f, (tx) =>
        finishAdvertisingOperation(tx, {
          workspaceId: f.workspaceId,
          operationId: operation,
          workerId: "original-worker",
          fence: claimed.operation.fence,
          state: "accepted",
          outcome: { controlledOriginal: true },
          now: new Date(),
        }),
      );
      if (state === "error")
        await h.client`UPDATE advertising_accounts SET state='error',capabilities='{}',account_revision=account_revision+1 WHERE id=${account}`;
      return {
        ...f,
        remoteAccount,
        remoteCampaign,
        connection,
        account,
        campaign,
        operation,
        credentialRef: credential.credentialRef,
        credentialBinding,
        original,
        originalProvider,
        setCreationBarrier: (barrier: () => Promise<void>) => {
          creationBarrier = barrier;
        },
        setRemoteStatus: (status: "PAUSED" | "ACTIVE") => {
          remoteStatus = status;
        },
        setPauseFailure: (mode: "none" | "response" | "transport") => {
          pauseFailure = mode;
        },
        calls,
        provider: createMetaStopProvider(
          {
            appId: "controlled-app",
            appSecret: "controlled-secret",
            effectsEnabled: true,
          },
          transport,
        ),
      };
    }
    type F = Awaited<ReturnType<typeof fixture>>;
    async function review(f: F, credentialReader = references()) {
      const [version] =
        await h.client`SELECT revision::text,intent_generation::text FROM advertising_campaigns WHERE id=${f.campaign}`;
      const prepared = await ownerTx(f, async (tx, current) => {
        const facts = await loadRemoteAdvertisingStopForOwnerInTransaction(
          tx,
          current,
          f.campaign,
          {
            expectedRevision: Number(version.revision),
            expectedIntentGeneration: Number(version.intent_generation),
          },
        );
        const credential = await credentialReader.readForOwner({
          tx,
          actor: current.actor,
          workspaceId: f.workspaceId,
          credentialRef: f.credentialRef,
          requiredScope: "ads_management",
        });
        if (!credential)
          throw new Error("actual_management_credential_required");
        return { facts, token: credential.accessToken };
      });
      const read = await f.provider.readCampaign({
        token: prepared.token,
        accountId: prepared.facts.remoteAccountId,
        campaignId: prepared.facts.remoteCampaignId,
        signal: new AbortController().signal,
      });
      if (!read.target) throw new Error("actual_exact_Meta_read_required");
      const verifiedTarget = read.target;
      return ownerTx(f, (tx, current) =>
        storeRemoteAdvertisingStopReviewInTransaction(
          tx,
          current,
          prepared.facts,
          verifiedTarget,
        ),
      );
    }
    async function confirm(
      f: F,
      r: Awaited<ReturnType<typeof review>>,
      requestKey = randomUUID(),
      database: AppDb = h.db,
    ) {
      return ownerTx(
        f,
        (tx, current) =>
          confirmRemoteAdvertisingStopInTransaction(
            tx,
            current,
            f.campaign,
            {
              reviewId: r.id,
              reviewHash: r.reviewHash,
              requestKey,
              confirmRemotePause: true,
            },
            async (t, c, ref) =>
              !!(await references().readForOwner({
                tx: t,
                actor: c.actor,
                workspaceId: c.workspaceId,
                credentialRef: ref,
                requiredScope: "ads_management",
              })),
          ),
        database,
      );
    }
    async function completePause(f: F, stopId: string) {
      const claimed = await service(f, (tx, ctx) =>
        claimRemoteAdvertisingStopInTransaction(tx, ctx, {
          stopId,
          workerId: "pause-worker",
          leaseMs: 60000,
        }),
      );
      if (!claimed || claimed.mode !== "pause")
        throw new Error("genuine_once_only_pause_claim_required");
      const credential = await service(f, (tx, ctx) =>
        references().readForService({
          tx,
          context: ctx,
          credentialRef: claimed.credentialRef,
        }),
      );
      if (!credential)
        throw new Error("actual_service_management_scope_required");
      const target = await f.provider.readCampaign({
        token: credential.accessToken,
        accountId: claimed.remoteAccountId,
        campaignId: claimed.remoteCampaignId,
        signal: new AbortController().signal,
      });
      if (!target.target) throw new Error("fresh_actual_pause_target_required");
      const pauseTarget = target.target;
      const original = await service(f, (tx, ctx) =>
        retainOriginalPauseDispatchInTransaction(tx, ctx.service, {
          workspaceId: f.workspaceId,
          stopId,
          workerId: claimed.workerId,
          fence: claimed.fence,
          target: pauseTarget,
        }),
      );
      const result = await f.provider.pauseCampaign({
        token: credential.accessToken,
        target: target.target,
        signal: new AbortController().signal,
      });
      await h.db.transaction((tx) =>
        retainOriginalDispatchResultInTransaction(tx, cap(), original, result),
      );
      const ticket = await service(f, (tx, ctx) =>
        beginRemoteStopObservationInTransaction(tx, ctx, {
          stopId,
          workerId: claimed.workerId,
          fence: claimed.fence,
        }),
      );
      const subsequent = await f.provider.readCampaign({
        token: credential.accessToken,
        accountId: claimed.remoteAccountId,
        campaignId: claimed.remoteCampaignId,
        signal: new AbortController().signal,
      });
      await h.db.transaction((tx) =>
        retainRemoteStopObservationInTransaction(
          tx,
          cap(),
          ticket,
          subsequent.target,
        ),
      );
      return ownerTx(f, (tx, current) =>
        getRemoteAdvertisingStopForOwnerInTransaction(tx, current, f.campaign),
      );
    }
    it("connected account control uses genuine purpose/vault and original receipts before a subsequent configuredPAUSED observation", async () => {
      const f = await fixture(),
        r = await review(f),
        stop = await confirm(f, r),
        view = await completePause(f, stop.id);
      expect(view).toMatchObject({
        state: "configured_paused_observed",
        remotePauseConfirmed: true,
        deliveryOrSpendStopped: false,
        originalDispatchesQuiescent: true,
      });
      expect(
        f.calls.filter(
          (c) => c.method === "POST" && c.path === `/v26.0/${f.remoteCampaign}`,
        ),
      ).toHaveLength(1);
      const [audit] =
        await h.client`SELECT a.workspace_id,a.actor_user_id,a.actor_kind,a.action,a.target_id FROM advertising_stop_intents p JOIN identity_audit_events a ON a.id=p.audit_id WHERE p.id=${stop.id}`;
      expect(audit).toEqual({
        workspace_id: f.workspaceId,
        actor_user_id: f.owner.actor.userId,
        actor_kind: "user",
        action: "advertising.remote_stop.requested",
        target_id: f.campaign,
      });
    });
    it("STOP-ERROR fresh dedicated management proof permits PAUSED for metadataerror without granting launch readiness", async () => {
      const f = await fixture("error");
      const [before] =
        await h.client`SELECT state,capabilities,account_revision::text FROM advertising_accounts WHERE id=${f.account}`;
      const r = await review(f),
        stop = await confirm(f, r),
        view = await completePause(f, stop.id);
      expect(view).toMatchObject({
        remotePauseConfirmed: true,
        deliveryOrSpendStopped: false,
      });
      const [after] =
        await h.client`SELECT state,capabilities,account_revision::text FROM advertising_accounts WHERE id=${f.account}`;
      expect(after).toEqual(before);
      expect(
        f.calls.filter(
          (c) => c.method === "POST" && c.path === `/v26.0/${f.remoteCampaign}`,
        ),
      ).toHaveLength(1);
    });

    async function replaceCredential(
      f: F,
      scopes: string[],
      expiresAt: string | null = null,
    ) {
      await ownerTx(f, (tx) =>
        createCredentialVault(keys, {
          activeKeyId: "stop31-v1",
        }).withAuthorizedTransaction(
          tx,
          f.owner.actor,
          f.workspaceId,
          "owner",
          ({ vault }) =>
            vault.replace(f.credentialBinding, f.credentialRef, 1, {
              accessToken: "controlled-stop31-management-token",
              refreshToken: "never-export-this-refresh",
              scopes,
              expiresAt,
            }),
        ),
      );
    }
    async function noStopRows(f: F) {
      expect(
        await h.client`SELECT id FROM advertising_stop_intents WHERE workspace_id=${f.workspaceId}`,
      ).toHaveLength(0);
      expect(
        f.calls.filter(
          (c) => c.method === "POST" && c.path === `/v26.0/${f.remoteCampaign}`,
        ),
      ).toHaveLength(0);
    }
    async function currentVersions(f: F) {
      const [version] =
        await h.client`SELECT revision::text,intent_generation::text FROM advertising_campaigns WHERE id=${f.campaign}`;
      return {
        revision: Number(version.revision),
        intentGeneration: Number(version.intent_generation),
      };
    }
    /** Actual owner local cancellation in a caller-selected connection, so a
     * second client can race it against a stop decision. */
    async function localCancel(
      f: F,
      options: {
        database?: AppDb;
        requestKey?: string;
        expected?: { revision: number; intentGeneration: number };
      } = {},
    ) {
      const expected = options.expected ?? (await currentVersions(f));
      return ownerTx(
        f,
        (tx, context) =>
          cancelLocalAdvertisingInTransaction(tx, context, f.campaign, {
            expectedRevision: expected.revision,
            expectedIntentGeneration: expected.intentGeneration,
            requestKey: options.requestKey ?? randomUUID(),
          }),
        options.database ?? h.db,
      );
    }
    const pauseWrites = (f: F) =>
      f.calls.filter(
        (c) => c.method === "POST" && c.path === `/v26.0/${f.remoteCampaign}`,
      );
    const creations = (f: F) =>
      f.calls.filter(
        (c) =>
          c.method === "POST" &&
          c.path === `/v26.0/act_${f.remoteAccount}/campaigns`,
      );
    /** The persisted placement a later Performance ingestion binds; a stop may
     * observe it but must never create another remote campaign. */
    async function placement(f: F) {
      const [row] =
        await h.client`SELECT s.ordinal,s.provider_id,o.id AS operation_id FROM advertising_operation_steps s JOIN advertising_operations o ON o.workspace_id=s.workspace_id AND o.id=s.operation_id WHERE s.workspace_id=${f.workspaceId} AND o.campaign_id=${f.campaign} ORDER BY s.ordinal`;
      return row;
    }
    async function performanceLinkage(f: F) {
      vi.stubEnv(
        "INTERNAL_JOB_SCOPES",
        "advertising.jobs.run,intelligence.jobs.run,performance.jobs.run",
      );
      try {
        return await h.db.transaction(async (tx) =>
          createPerformanceConnectionLookup({
            read: async () => ({
              plaintext: "controlled-performance-token",
              expiresAt: new Date(Date.now() + 3_600_000),
            }),
          }).resolve(tx, {
            workspaceId: f.workspaceId,
            sourceId: f.account,
            initiatorUserId: f.owner.actor.userId,
            serviceContext: await requireServiceWorkspaceInTransaction(
              tx,
              serviceCapabilityForCli("performance.jobs.run"),
              {
                workspaceId: f.workspaceId,
                initiatorUserId: f.owner.actor.userId,
              },
              "owner",
            ),
          }),
        );
      } finally {
        vi.stubEnv(
          "INTERNAL_JOB_SCOPES",
          "advertising.jobs.run,intelligence.jobs.run",
        );
      }
    }
    it("stop access rejects missingmanagement, expired/revoked credentials and actual key loss", async () => {
      for (const mode of ["grant", "expiry", "revoke", "key"]) {
        const f = await fixture("error");
        if (mode === "grant") await replaceCredential(f, ["ads_read"]);
        if (mode === "expiry")
          await replaceCredential(
            f,
            ["ads_management"],
            new Date(Date.now() - 1000).toISOString(),
          );
        if (mode === "revoke")
          await ownerTx(f, (tx) =>
            references().revoke({
              tx,
              actor: f.owner.actor,
              workspaceId: f.workspaceId,
              credentialRef: f.credentialRef,
            }),
          );
        const reader =
          mode === "key"
            ? createAdvertisingCredentialReference({
                keyring: { getKey: async () => null },
              })
            : references();
        await expect(review(f, reader)).rejects.toBeDefined();
        await noStopRows(f);
      }
    });
    it("stop access rejects disconnected/expired accounts and disconnected/revoked connections without looking at readonlyMetricsproof", async () => {
      for (const mode of [
        "account-expired",
        "account-disconnected",
        "connection-disconnected",
        "connection-revoked",
      ]) {
        const f = await fixture("error");
        if (mode === "account-expired")
          await h.client`UPDATE advertising_accounts SET state='expired' WHERE id=${f.account}`;
        if (mode === "account-disconnected")
          await h.client`UPDATE advertising_accounts SET state='disconnected' WHERE id=${f.account}`;
        if (mode === "connection-disconnected")
          await h.client`UPDATE advertising_connections SET state='disconnected' WHERE id=${f.connection}`;
        if (mode === "connection-revoked")
          await h.client`UPDATE advertising_connections SET revoked_at=clock_timestamp() WHERE id=${f.connection}`;
        await expect(review(f)).rejects.toMatchObject({
          code: "PROVIDER_UNAVAILABLE",
        });
        await noStopRows(f);
      }
    });
    async function preparedProof(f: F) {
      const [version] =
        await h.client`SELECT revision::text,intent_generation::text FROM advertising_campaigns WHERE id=${f.campaign}`;
      const before = await ownerTx(f, (tx, current) =>
        loadRemoteAdvertisingStopForOwnerInTransaction(
          tx,
          current,
          f.campaign,
          {
            expectedRevision: Number(version.revision),
            expectedIntentGeneration: Number(version.intent_generation),
          },
        ),
      );
      const credential = await ownerTx(f, (tx, current) =>
        references().readForOwner({
          tx,
          actor: current.actor,
          workspaceId: f.workspaceId,
          credentialRef: f.credentialRef,
          requiredScope: "ads_management",
        }),
      );
      if (!credential) throw new Error("actual_credential_required");
      const read = await f.provider.readCampaign({
        token: credential.accessToken,
        accountId: before.remoteAccountId,
        campaignId: before.remoteCampaignId,
        signal: new AbortController().signal,
      });
      if (!read.target) throw new Error("actual_read_proof_required");
      return { before, target: read.target, token: credential.accessToken };
    }
    it("cannot persist a serialized/forged exact-target proof or a proof after currentaccount revision changes", async () => {
      const f = await fixture("error"),
        proof = await preparedProof(f);
      const fake = JSON.parse(JSON.stringify(proof.target));
      await expect(
        ownerTx(f, (tx, current) =>
          storeRemoteAdvertisingStopReviewInTransaction(
            tx,
            current,
            proof.before,
            fake,
          ),
        ),
      ).rejects.toMatchObject({ code: "CONFLICT" });
      const next = await preparedProof(f);
      await h.client`UPDATE advertising_accounts SET account_revision=account_revision+1 WHERE id=${f.account}`;
      await expect(
        ownerTx(f, (tx, current) =>
          storeRemoteAdvertisingStopReviewInTransaction(
            tx,
            current,
            next.before,
            next.target,
          ),
        ),
      ).rejects.toMatchObject({ code: "CONFLICT" });
      await noStopRows(f);
    });
    it("rejects a genuine read whose appclock observation is stale relative to the actual DBclock", async () => {
      const f = await fixture("error");
      const [version] =
        await h.client`SELECT revision::text,intent_generation::text FROM advertising_campaigns WHERE id=${f.campaign}`;
      const before = await ownerTx(f, (tx, current) =>
        loadRemoteAdvertisingStopForOwnerInTransaction(
          tx,
          current,
          f.campaign,
          {
            expectedRevision: Number(version.revision),
            expectedIntentGeneration: Number(version.intent_generation),
          },
        ),
      );
      const now = Date.now(),
        spy = vi.spyOn(Date, "now").mockReturnValue(now - 61000);
      let target: VerifiedMetaStopTarget | null = null;
      try {
        target = (
          await f.provider.readCampaign({
            token: "controlled-stop31-management-token",
            accountId: before.remoteAccountId,
            campaignId: before.remoteCampaignId,
            signal: new AbortController().signal,
          })
        ).target;
      } finally {
        spy.mockRestore();
      }
      if (!target) throw new Error("stale_actual_read_required");
      const stale = target;
      await expect(
        ownerTx(f, (tx, current) =>
          storeRemoteAdvertisingStopReviewInTransaction(
            tx,
            current,
            before,
            stale,
          ),
        ),
      ).rejects.toThrow(/stale/);
      await noStopRows(f);
    });
    it("currentowner precedes key replay; twoactualclients coalesce keys and replay survives credential loss without anotherPOST", async () => {
      const f = await fixture("error"),
        r = await review(f),
        key = randomUUID();
      const [one, two] = await Promise.all([
        confirm(f, r, key),
        confirm(f, r, randomUUID(), dbB),
      ]);
      expect(two.id).toBe(one.id);
      const [count] =
        await h.client`SELECT count(*)::int AS count FROM advertising_stop_intents WHERE workspace_id=${f.workspaceId}`;
      expect(count.count).toBe(1);
      await ownerTx(f, (tx) =>
        references().revoke({
          tx,
          actor: f.owner.actor,
          workspaceId: f.workspaceId,
          credentialRef: f.credentialRef,
        }),
      );
      expect(await confirm(f, r, key)).toMatchObject({
        id: one.id,
        replayed: true,
      });
      await expect(
        ownerTx(f, (tx, current) =>
          confirmRemoteAdvertisingStopInTransaction(
            tx,
            current,
            f.campaign,
            {
              reviewId: r.id,
              reviewHash: "b".repeat(64),
              requestKey: key,
              confirmRemotePause: true,
            },
            async () => {
              throw new Error("credential_callback_must_not_run");
            },
          ),
        ),
      ).rejects.toThrow(/request key/);
      expect(
        f.calls.filter(
          (c) => c.method === "POST" && c.path === `/v26.0/${f.remoteCampaign}`,
        ),
      ).toHaveLength(0);
    });
    it("member and removedowner cannot create/replay; genuine successor can explicitly supersede using the persisted originalprivate reference", async () => {
      const f = await fixture("error"),
        successor = await h.ownerFixture({ includeAdvertising: true }),
        r = await review(f),
        key = randomUUID(),
        first = await confirm(f, r, key);
      await h.client`INSERT INTO identity_memberships(workspace_id,user_id) VALUES(${f.workspaceId},${successor.owner.actor.userId})`;
      const replacement = { ...f, owner: successor.owner };
      await expect(review(replacement)).rejects.toMatchObject({
        code: "FORBIDDEN",
      });
      await h.client.begin(async (tx) => {
        await tx`UPDATE identity_workspaces SET owner_user_id=${successor.owner.actor.userId} WHERE id=${f.workspaceId}`;
        await tx`DELETE FROM identity_memberships WHERE workspace_id=${f.workspaceId} AND user_id=${f.owner.actor.userId}`;
      });
      await expect(confirm(f, r, key)).rejects.toMatchObject({
        code: "NOT_FOUND",
      });
      const next = await confirm(replacement, await review(replacement));
      expect(next.intentGeneration).toBe(first.intentGeneration + 1);
      const [old] =
        await h.client`SELECT state,actor_id FROM advertising_stop_intents WHERE id=${first.id}`;
      expect(old).toEqual({
        state: "superseded",
        actor_id: f.owner.actor.userId,
      });
      expect(await completePause(replacement, next.id)).toMatchObject({
        remotePauseConfirmed: true,
        deliveryOrSpendStopped: false,
      });
      const [account] =
        await h.client`SELECT state,capabilities FROM advertising_accounts WHERE id=${f.account}`;
      expect(account).toEqual({ state: "error", capabilities: {} });
    });
    it("rolled back stop confirmation leaves no generation advance, request binding or actual command audit", async () => {
      const f = await fixture("error"),
        r = await review(f);
      const [before] =
        await h.client`SELECT revision::text,intent_generation::text,current_stop_id,stop_state FROM advertising_campaigns WHERE id=${f.campaign}`;
      const [audits] =
        await h.client`SELECT count(*)::int AS count FROM identity_audit_events WHERE workspace_id=${f.workspaceId} AND action='advertising.remote_stop.requested'`;
      await expect(
        ownerTx(f, async (tx, current) => {
          await confirmRemoteAdvertisingStopInTransaction(
            tx,
            current,
            f.campaign,
            {
              reviewId: r.id,
              reviewHash: r.reviewHash,
              requestKey: randomUUID(),
              confirmRemotePause: true,
            },
            async (t, c, ref) =>
              !!(await references().readForOwner({
                tx: t,
                actor: c.actor,
                workspaceId: c.workspaceId,
                credentialRef: ref,
                requiredScope: "ads_management",
              })),
          );
          throw new Error("deliberate_remote_stop_rollback");
        }),
      ).rejects.toThrow("deliberate_remote_stop_rollback");
      const [after] =
        await h.client`SELECT revision::text,intent_generation::text,current_stop_id,stop_state FROM advertising_campaigns WHERE id=${f.campaign}`;
      expect(after).toEqual(before);
      const [end] =
        await h.client`SELECT count(*)::int AS count FROM identity_audit_events WHERE workspace_id=${f.workspaceId} AND action='advertising.remote_stop.requested'`;
      expect(end.count).toBe(audits.count);
      await noStopRows(f);
    });
    it("native immutable stop/review/originalreceipt/observation guards preserve real facts against changes,DELETE andTRUNCATE", async () => {
      const f = await fixture("error"),
        stop = await confirm(f, await review(f));
      await completePause(f, stop.id);
      for (const table of [
        "advertising_stop_requests",
        "advertising_dispatch_reservations",
        "advertising_dispatch_terminal_receipts",
        "advertising_stop_observations",
      ]) {
        for (const statement of [
          `UPDATE ${table} SET id=id`,
          `DELETE FROM ${table}`,
          `TRUNCATE ${table} CASCADE`,
        ])
          await expect(h.client.unsafe(statement)).rejects.toMatchObject({
            code: "55000",
          });
      }
      for (const [table, update] of [
        ["advertising_stop_reviews", "actor_id=gen_random_uuid()"],
        [
          "advertising_stop_intents",
          "remote_campaign_id=remote_campaign_id||'1'",
        ],
      ]) {
        for (const statement of [
          `UPDATE ${table} SET ${update}`,
          `DELETE FROM ${table}`,
          `TRUNCATE ${table} CASCADE`,
        ])
          await expect(h.client.unsafe(statement)).rejects.toMatchObject({
            code: "55000",
          });
      }
      expect(
        await ownerTx(f, (tx, current) =>
          getRemoteAdvertisingStopForOwnerInTransaction(
            tx,
            current,
            f.campaign,
          ),
        ),
      ).toMatchObject({
        remotePauseConfirmed: true,
        deliveryOrSpendStopped: false,
      });
    });
    it("default PAUSED runtime binds actual owner review, genuine worker scope and subsequent observation without launch promotion", async () => {
      const f = await fixture("error");
      const runtime = createRemoteAdvertisingStopRuntime({
        db: h.db,
        keyring: keys,
        provider: f.provider,
      });
      const r = await runtime.review(f.owner.actor, f.workspaceId, f.campaign, {
        expectedRevision: 1,
        expectedIntentGeneration: 1,
      });
      const command = await runtime.confirm(
        f.owner.actor,
        f.workspaceId,
        f.campaign,
        {
          reviewId: r.id,
          reviewHash: r.reviewHash,
          requestKey: randomUUID(),
          confirmRemotePause: true,
        },
      );
      expect(await runtime.run(cap(), command.id)).toMatchObject({
        processed: true,
        remotePauseConfirmed: true,
        originalDispatchesQuiescent: true,
        deliveryOrSpendStopped: false,
      });
      expect(
        await runtime.status(f.owner.actor, f.workspaceId, f.campaign),
      ).toMatchObject({
        remotePauseConfirmed: true,
        deliveryOrSpendStopped: false,
      });
      const [account] =
        await h.client`SELECT state,capabilities FROM advertising_accounts WHERE id=${f.account}`;
      expect(account).toEqual({ state: "error", capabilities: {} });
    });
    it("default PAUSED runtime rejects a structural service forgery before lookup or transport", async () => {
      const f = await fixture("error"),
        runtime = createRemoteAdvertisingStopRuntime({
          db: h.db,
          keyring: keys,
          provider: f.provider,
        });
      const count = f.calls.length;
      await expect(
        runtime.run(
          { purpose: "advertising.jobs.run" } as ReturnType<typeof cap>,
          randomUUID(),
        ),
      ).rejects.toMatchObject({ code: "FORBIDDEN" });
      expect(f.calls).toHaveLength(count);
      await noStopRows(f);
    });
    for (const lockedTable of ["workspace", "account"] as const) {
      it(`default PAUSED runtime ends its budget while an actual ${lockedTable} lock remains held`, async () => {
        const f = await fixture("error"),
          stop = await confirm(f, await review(f));
        const runtime = createRemoteAdvertisingStopRuntime({
          db: h.db,
          keyring: keys,
          provider: f.provider,
        });
        let unblock!: () => void, locked!: () => void;
        const held = new Promise<void>((resolve) => {
          locked = resolve;
        });
        const release = new Promise<void>((resolve) => {
          unblock = resolve;
        });
        const lock = other.begin(async (tx) => {
          if (lockedTable === "workspace")
            await tx`SELECT id FROM identity_workspaces WHERE id=${f.workspaceId} FOR UPDATE`;
          else
            await tx`SELECT id FROM advertising_accounts WHERE id=${f.account} FOR UPDATE`;
          locked();
          await release;
        });
        await held;
        const before = f.calls.length;
        let settled = false;
        const attempt = runtime
          .run(cap(), stop.id, { budgetMs: 80 })
          .then(
            (value) => ({ value, error: null }),
            (error: unknown) => ({ value: null, error }),
          )
          .finally(() => {
            settled = true;
          });
        let finishedWhileLocked = false;
        try {
          await new Promise((resolve) => setTimeout(resolve, 350));
          finishedWhileLocked = settled;
        } finally {
          unblock();
          await lock;
        }
        const result = await attempt;
        expect(finishedWhileLocked).toBe(true);
        expect(result.error).toMatchObject({ code: "PROVIDER_UNAVAILABLE" });
        expect(f.calls).toHaveLength(before);
        expect(
          await h.client`SELECT id FROM advertising_dispatch_reservations WHERE stop_id=${stop.id}`,
        ).toHaveLength(0);
        const [persisted] =
          await h.client`SELECT fence::text,lease_owner FROM advertising_stop_intents WHERE id=${stop.id}`;
        expect(persisted).toEqual({ fence: "0", lease_owner: null });
      });
    }
    it("default PAUSED runtime starts no HTTP after a real claim COMMIT acknowledgment exhausts the original budget", async () => {
      const f = await fixture("error"),
        stop = await confirm(f, await review(f));
      let transactions = 0;
      const delayed = new Proxy(h.db, {
        get(target, property) {
          const value = Reflect.get(target, property, target);
          if (property !== "transaction")
            return typeof value === "function" ? value.bind(target) : value;
          return async (...args: Parameters<AppDb["transaction"]>) => {
            const ordinal = ++transactions;
            const result = await Reflect.apply(value, target, args);
            if (ordinal === 2)
              await new Promise((resolve) => setTimeout(resolve, 250));
            return result;
          };
        },
      });
      const runtime = createRemoteAdvertisingStopRuntime({
        db: delayed,
        keyring: keys,
        provider: f.provider,
      });
      const before = f.calls.length;
      await expect(
        runtime.run(cap(), stop.id, { budgetMs: 180 }),
      ).rejects.toMatchObject({ code: "PROVIDER_UNAVAILABLE" });
      expect(f.calls).toHaveLength(before);
      expect(
        await h.client`SELECT id FROM advertising_dispatch_reservations WHERE stop_id=${stop.id}`,
      ).toHaveLength(0);
      const [persisted] =
        await h.client`SELECT fence::text,lease_owner FROM advertising_stop_intents WHERE id=${stop.id}`;
      expect(persisted.fence).toBe("1");
      expect(persisted.lease_owner).toBeTruthy();
    });
    async function reserveActive(f: F) {
      const operation = randomUUID(),
        reviewId = randomUUID();
      const [version] =
        await h.client`SELECT a.account_revision::text,n.connection_revision::text,c.intent_generation::text FROM advertising_campaigns c JOIN advertising_accounts a ON a.id=c.account_id AND a.workspace_id=c.workspace_id JOIN advertising_connections n ON n.id=a.connection_id AND n.workspace_id=a.workspace_id WHERE c.id=${f.campaign}`;
      const request: ProviderDispatchStep = {
        ordinal: 0,
        kind: "activate_campaign",
        method: "POST",
        path: f.remoteCampaign,
        body: { status: "ACTIVE" },
        providerKey: `activate:${operation}`,
        localId: f.campaign,
      };
      await h.client`INSERT INTO advertising_reviews(id,workspace_id,campaign_id,actor_id,campaign_revision,intent_generation,canonical_snapshot,snapshot_hash,dependency_versions,expires_at,consumed_at) VALUES(${reviewId},${f.workspaceId},${f.campaign},${f.owner.actor.userId},1,${version.intent_generation},'{}',${"c".repeat(64)},${JSON.stringify({ advertisingExecution: { accountRevision: Number(version.account_revision), connectionRevision: Number(version.connection_revision) } })}::jsonb,clock_timestamp()+interval '10 minutes',clock_timestamp())`;
      await h.client`INSERT INTO advertising_operations(id,workspace_id,campaign_id,review_id,actor_id,request_key,request_hash,snapshot,snapshot_hash,account_revision,connection_revision,intent_generation,state,kind,creation_operation_id) VALUES(${operation},${f.workspaceId},${f.campaign},${reviewId},${f.owner.actor.userId},${randomUUID()},${"d".repeat(64)},'{}',${"c".repeat(64)},${version.account_revision},${version.connection_revision},${version.intent_generation},'queued','activate',${f.operation})`;
      await h.client`UPDATE advertising_campaigns SET lifecycle='accepted',activation_state='submitting',accepted_activation_operation_id=${operation} WHERE id=${f.campaign}`;
      await h.client`INSERT INTO advertising_operation_steps(workspace_id,operation_id,ordinal,kind,stable_provider_key,request_hash,request,state,fence) VALUES(${f.workspaceId},${operation},0,'activate_campaign',${request.providerKey},${sha256(stableJson(request))},${JSON.stringify(request)}::jsonb,'prepared',1)`;
      const claimed = await service(f, (tx) =>
        claimAdvertisingOperation(tx, {
          workspaceId: f.workspaceId,
          operationId: operation,
          workerId: "controlled-active-worker",
          now: new Date(),
          leaseMs: 60000,
        }),
      );
      if (!claimed) throw new Error("actual_active_claim_required");
      const original = await service(f, async (tx, ctx) => {
        await reserveAdvertisingStep(tx, {
          workspaceId: f.workspaceId,
          operationId: operation,
          actorId: f.owner.actor.userId,
          ordinal: 0,
          workerId: "controlled-active-worker",
          fence: claimed.operation.fence,
          now: new Date(),
        });
        return retainOriginalOperationDispatchInTransaction(tx, ctx.service, {
          workspaceId: f.workspaceId,
          operationId: operation,
          ordinal: 0,
          workerId: "controlled-active-worker",
          fence: claimed.operation.fence,
        });
      });
      return { operation, request, original, fence: claimed.operation.fence };
    }
    it("a genuine earlier ACTIVE original can complete after PAUSED; only a fresh explicit stop after its closed response can confirm", async () => {
      const f = await fixture(),
        active = await reserveActive(f),
        stop = await confirm(f, await review(f));
      const first = await completePause(f, stop.id);
      expect(first).toMatchObject({
        configuredStatus: "PAUSED",
        remotePauseConfirmed: false,
        originalDispatchesQuiescent: false,
        manualResolutionRequired: true,
      });
      const result = await f.originalProvider.dispatchStep(
        "controlled-stop31-management-token",
        active.request,
        new Map(),
        undefined,
        new AbortController().signal,
      );
      expect(result.state).toBe("confirmed");
      await h.db.transaction((tx) =>
        retainOriginalDispatchResultInTransaction(
          tx,
          cap(),
          active.original,
          result,
        ),
      );
      const persisted = await service(f, (tx) =>
        recordAdvertisingStepResult(tx, {
          workspaceId: f.workspaceId,
          operationId: active.operation,
          ordinal: 0,
          workerId: "controlled-active-worker",
          fence: active.fence,
          result,
          now: new Date(),
        }),
      );
      expect(persisted.acceptedByFence).toBe(false);
      expect(
        await ownerTx(f, (tx, current) =>
          getRemoteAdvertisingStopForOwnerInTransaction(
            tx,
            current,
            f.campaign,
          ),
        ),
      ).toMatchObject({ remotePauseConfirmed: false });
      const next = await confirm(f, await review(f));
      expect(next.id).not.toBe(stop.id);
      expect(next.intentGeneration).toBe(stop.intentGeneration + 1);
      expect(await completePause(f, next.id)).toMatchObject({
        remotePauseConfirmed: true,
        originalDispatchesQuiescent: true,
        deliveryOrSpendStopped: false,
      });
    });
    it("a PAUSED read issued before the verified boundary cannot certify a later quiescent original set", async () => {
      const f = await fixture(),
        stop = await confirm(f, await review(f));
      await completePause(f, stop.id);
      const proof = await f.provider.readCampaign({
        token: "controlled-stop31-management-token",
        accountId: f.remoteAccount,
        campaignId: f.remoteCampaign,
        signal: new AbortController().signal,
      });
      expect(proof.target).not.toBeNull();
      const claimed = await service(f, (tx, ctx) =>
        claimRemoteAdvertisingStopInTransaction(tx, ctx, {
          stopId: stop.id,
          workerId: "read-only-worker",
          leaseMs: 60000,
          readOnly: true,
        }),
      );
      if (!claimed) throw new Error("actual_read_claim_required");
      const ticket = await service(f, (tx, ctx) =>
        beginRemoteStopObservationInTransaction(tx, ctx, {
          stopId: stop.id,
          workerId: claimed.workerId,
          fence: claimed.fence,
        }),
      );
      await expect(
        h.db.transaction((tx) =>
          retainRemoteStopObservationInTransaction(
            tx,
            cap(),
            ticket,
            proof.target,
          ),
        ),
      ).rejects.toThrow(/subsequent/);
    });
    it("unknown original PAUSED plus repeated PAUSED GET remains manual; owner reconciliation and worker restart issue no second POST", async () => {
      const f = await fixture("error", true),
        runtime = createRemoteAdvertisingStopRuntime({
          db: h.db,
          keyring: keys,
          provider: f.provider,
        });
      const r = await review(f),
        stop = await confirm(f, r);
      expect(await runtime.run(cap(), stop.id)).toMatchObject({
        remotePauseConfirmed: false,
        originalDispatchesQuiescent: false,
      });
      expect(
        await runtime.reconcile(f.owner.actor, f.workspaceId, f.campaign),
      ).toMatchObject({
        busy: false,
        remotePauseConfirmed: false,
        status: { configuredStatus: "PAUSED", manualResolutionRequired: true },
      });
      expect(await runtime.run(cap(), stop.id)).toMatchObject({
        remotePauseConfirmed: false,
        originalDispatchesQuiescent: false,
      });
      const replay = await confirm(f, await review(f));
      expect(replay.id).toBe(stop.id);
      expect(replay.intentGeneration).toBe(stop.intentGeneration);
      expect(
        f.calls.filter(
          (c) => c.method === "POST" && c.path === `/v26.0/${f.remoteCampaign}`,
        ),
      ).toHaveLength(1);
    });
    it("owner GET-only reconciliation cannot steal a live write lease and needs no fabricated service capability", async () => {
      const f = await fixture("error"),
        stop = await confirm(f, await review(f));
      const claim = await service(f, (tx, ctx) =>
        claimRemoteAdvertisingStopInTransaction(tx, ctx, {
          stopId: stop.id,
          workerId: "live-write-worker",
          leaseMs: 60000,
        }),
      );
      if (!claim) throw new Error("live_lease_required");
      const runtime = createRemoteAdvertisingStopRuntime({
          db: h.db,
          keyring: keys,
          provider: f.provider,
        }),
        before = f.calls.length;
      expect(
        await runtime.reconcile(f.owner.actor, f.workspaceId, f.campaign),
      ).toMatchObject({ busy: true });
      expect(f.calls).toHaveLength(before);
      const [after] =
        await h.client`SELECT fence::text,lease_owner FROM advertising_stop_intents WHERE id=${stop.id}`;
      expect(after).toEqual({
        fence: String(claim.fence),
        lease_owner: "live-write-worker",
      });
      await h.client`UPDATE advertising_stop_intents SET lease_expires_at=clock_timestamp()-interval '1 second' WHERE id=${stop.id}`;
      vi.stubEnv("INTERNAL_JOB_SCOPES", "");
      try {
        expect(
          await runtime.reconcile(f.owner.actor, f.workspaceId, f.campaign),
        ).toMatchObject({
          busy: false,
          remotePauseConfirmed: true,
          deliveryOrSpendStopped: false,
        });
      } finally {
        vi.stubEnv(
          "INTERNAL_JOB_SCOPES",
          "advertising.jobs.run,intelligence.jobs.run",
        );
      }
      expect(
        f.calls.filter(
          (c) => c.method === "POST" && c.path === `/v26.0/${f.remoteCampaign}`,
        ),
      ).toHaveLength(0);
    });
    it("actual mounted owner and service routes bind the real default stop kernels; reject extra tenant and wrong origin", async () => {
      const f = await fixture("error"),
        runtime = createRemoteAdvertisingStopRuntime({
          db: h.db,
          keyring: keys,
          provider: f.provider,
        });
      mounted.actor.mockResolvedValue(f.owner.actor);
      mounted.runtime.mockReturnValue(runtime);
      vi.stubEnv("APP_ORIGIN", "http://stop31.local");
      const base = `http://stop31.local/api/advertising/${f.workspaceId}/campaigns/${f.campaign}/remote-stop`;
      const request = (
        path: string,
        body: unknown,
        origin = "http://stop31.local",
      ) =>
        new Request(path, {
          method: "POST",
          headers: {
            origin,
            "sec-fetch-site": "same-origin",
            "content-type": "application/json",
          },
          body: JSON.stringify(body),
        });
      const denied = await mountedReview(
        request(
          `${base}/review`,
          { expectedRevision: 1, expectedIntentGeneration: 1 },
          "http://foreign.local",
        ),
      );
      expect(denied.status).toBe(403);
      const reviewed = await mountedReview(
        request(`${base}/review`, {
          expectedRevision: 1,
          expectedIntentGeneration: 1,
        }),
      );
      expect(reviewed.status).toBe(200);
      const r = (await reviewed.json()).data;
      const confirmed = await mountedConfirm(
        request(`${base}/confirm`, {
          reviewId: r.id,
          reviewHash: r.reviewHash,
          requestKey: randomUUID(),
          confirmRemotePause: true,
        }),
      );
      expect(confirmed.status).toBe(200);
      const stop = (await confirmed.json()).data;
      const worker = (body: unknown) =>
        new Request("http://stop31.local/api/internal/jobs/advertising/run", {
          method: "POST",
          headers: {
            "content-type": "application/json",
            authorization: `Bearer ${process.env.INTERNAL_JOB_TOKEN}`,
          },
          body: JSON.stringify(body),
        });
      expect(
        (
          await mountedWorker(
            worker({ stopId: stop.id, workspaceId: randomUUID() }),
          )
        ).status,
      ).toBe(400);
      const run = await mountedWorker(
        worker({ stopId: stop.id, budgetMs: 5000 }),
      );
      expect(run.status).toBe(200);
      expect((await run.json()).data).toMatchObject({
        remotePauseConfirmed: true,
        deliveryOrSpendStopped: false,
      });
      const reconciled = await mountedReconcile(
        request(`${base}/reconcile`, {}),
      );
      expect(reconciled.status).toBe(200);
      expect((await reconciled.json()).data).toMatchObject({
        busy: false,
        remotePauseConfirmed: true,
      });
      const status = await mountedStatus(new Request(base));
      expect(status.status).toBe(200);
      expect((await status.json()).data).toMatchObject({
        remotePauseConfirmed: true,
        deliveryOrSpendStopped: false,
      });
    });
    it("actual grant revocation during target GET prevents the default runtime PAUSED reservation and POST", async () => {
      const f = await fixture("error"),
        stop = await confirm(f, await review(f));
      const transport = async () => {
        await ownerTx(f, (tx) =>
          references().revoke({
            tx,
            actor: f.owner.actor,
            workspaceId: f.workspaceId,
            credentialRef: f.credentialRef,
          }),
        );
        return Response.json({
          id: f.remoteCampaign,
          account_id: f.remoteAccount,
          status: "PAUSED",
          configured_status: "PAUSED",
        });
      };
      const runtime = createRemoteAdvertisingStopRuntime({
        db: h.db,
        keyring: keys,
        provider: createMetaStopProvider(
          {
            appId: "controlled-app",
            appSecret: "controlled-secret",
            effectsEnabled: true,
          },
          transport,
        ),
      });
      await expect(runtime.run(cap(), stop.id)).rejects.toMatchObject({
        code: "PROVIDER_UNAVAILABLE",
      });
      expect(
        await h.client`SELECT id FROM advertising_dispatch_reservations WHERE stop_id=${stop.id}`,
      ).toHaveLength(0);
      expect(
        f.calls.filter(
          (c) => c.method === "POST" && c.path === `/v26.0/${f.remoteCampaign}`,
        ),
      ).toHaveLength(0);
    });
    it("real production runner repository retains only its original late response after actual owner and vault authority loss", async () => {
      const f = await fixture(),
        replacement = await h.ownerFixture({ includeAdvertising: true }),
        operation = randomUUID(),
        reviewId = randomUUID();
      const request: ProviderDispatchStep = {
        ordinal: 0,
        kind: "campaign",
        method: "POST",
        path: `act_${f.remoteAccount}/campaigns`,
        body: { status: "PAUSED" },
        providerKey: `late:${operation}`,
        localId: f.campaign,
      };
      await h.client`INSERT INTO advertising_reviews(id,workspace_id,campaign_id,actor_id,campaign_revision,canonical_snapshot,snapshot_hash,dependency_versions,expires_at,consumed_at) VALUES(${reviewId},${f.workspaceId},${f.campaign},${f.owner.actor.userId},1,'{}',${"e".repeat(64)},${JSON.stringify({ advertisingExecution: { accountRevision: 1, connectionRevision: 1 } })}::jsonb,clock_timestamp()+interval '10 minutes',clock_timestamp())`;
      await h.client`INSERT INTO advertising_operations(id,workspace_id,campaign_id,review_id,actor_id,request_key,request_hash,snapshot,snapshot_hash,account_revision,connection_revision,state) VALUES(${operation},${f.workspaceId},${f.campaign},${reviewId},${f.owner.actor.userId},${randomUUID()},${"f".repeat(64)},'{"adSets":[]}',${"e".repeat(64)},1,1,'queued')`;
      await h.client`INSERT INTO advertising_operation_steps(workspace_id,operation_id,ordinal,kind,stable_provider_key,request_hash,request,state,fence) VALUES(${f.workspaceId},${operation},0,'campaign',${request.providerKey},${sha256(stableJson(request))},${JSON.stringify(request)}::jsonb,'prepared',1)`;
      await h.client`UPDATE advertising_campaigns SET lifecycle='submitting' WHERE id=${f.campaign}`;
      const repository = createAdvertisingRunnerRepository(
        {
          db: h.db,
          provider: f.originalProvider,
          creativeAssets: createCreativeAssetPort(),
          credentials: { getCredential: async () => null },
          planning: { check: async () => ({ allowed: false }) },
          billing: { check: async () => ({ allowed: false }) },
          withServiceMutation: async (capability, job, required, run) =>
            h.db.transaction(async (tx) =>
              run(
                tx,
                await requireServiceWorkspaceInTransaction(
                  tx,
                  capability,
                  job,
                  required,
                ),
              ),
            ),
        },
        cap(),
        {
          workspaceId: f.workspaceId,
          initiatorUserId: f.owner.actor.userId,
          operationId: operation,
        },
      );
      const claimed = await repository.claim({
        workerId: "production-original",
        now: new Date(),
        leaseMs: 60000,
      });
      if (!claimed) throw new Error("real_production_claim_required");
      expect(
        await repository.reserve({
          operation: claimed,
          step: claimed.steps[0],
          workerId: "production-original",
          now: new Date(),
        }),
      ).toBe(true);
      let release!: () => void, started!: () => void;
      const barrier = new Promise<void>((r) => {
          release = r;
        }),
        entered = new Promise<void>((r) => {
          started = r;
        });
      f.setCreationBarrier(async () => {
        started();
        await barrier;
      });
      const originalResponse = f.originalProvider.dispatchStep(
        "controlled-stop31-management-token",
        request,
        new Map(),
        undefined,
        new AbortController().signal,
      );
      await entered;
      await ownerTx(f, (tx) =>
        references().revoke({
          tx,
          actor: f.owner.actor,
          workspaceId: f.workspaceId,
          credentialRef: f.credentialRef,
        }),
      );
      await h.client.begin(async (tx) => {
        await tx`INSERT INTO identity_memberships(workspace_id,user_id) VALUES(${f.workspaceId},${replacement.owner.actor.userId})`;
        await tx`UPDATE identity_workspaces SET owner_user_id=${replacement.owner.actor.userId} WHERE id=${f.workspaceId}`;
        await tx`DELETE FROM identity_memberships WHERE workspace_id=${f.workspaceId} AND user_id=${f.owner.actor.userId}`;
      });
      release();
      const result = await originalResponse;
      expect(result.state).toBe("confirmed");
      expect(
        await repository.record({
          operation: claimed,
          step: claimed.steps[0],
          workerId: "production-original",
          result,
          now: new Date(),
        }),
      ).toBe(false);
      const [receipt] =
        await h.client`SELECT r.outcome,a.action,a.actor_kind,a.actor_user_id,a.workspace_id FROM advertising_dispatch_reservations d JOIN advertising_dispatch_terminal_receipts r ON r.reservation_id=d.id JOIN identity_audit_events a ON a.id=r.audit_id WHERE d.operation_id=${operation}`;
      expect(receipt).toEqual({
        outcome: "confirmed_response",
        action: "advertising.dispatch.original_response",
        actor_kind: "system",
        actor_user_id: null,
        workspace_id: f.workspaceId,
      });
      const [step] =
        await h.client`SELECT state FROM advertising_operation_steps WHERE operation_id=${operation}`;
      expect(step.state).toBe("dispatching");
    });
    it("remote pause preserves genuine held quota/allocation settlement barriers and immutable original accepted facts", async () => {
      const f = await fixture();
      await h.reserve(f);
      const digest = async () => {
        const [row] =
          await h.client`SELECT encode(digest(jsonb_build_object('usage',(SELECT jsonb_agg(to_jsonb(t) ORDER BY t.meter) FROM billing_pilot_usage t WHERE workspace_id=${f.workspaceId}),'reservations',(SELECT jsonb_agg(to_jsonb(t) ORDER BY t.id) FROM billing_pilot_reservations t WHERE workspace_id=${f.workspaceId}),'lines',(SELECT jsonb_agg(to_jsonb(t) ORDER BY t.reservation_id,t.meter) FROM billing_pilot_reservation_lines t WHERE workspace_id=${f.workspaceId}),'allocations',(SELECT jsonb_agg(to_jsonb(t) ORDER BY t.id) FROM billing_pilot_resource_allocations t WHERE workspace_id=${f.workspaceId}),'generations',(SELECT jsonb_agg(to_jsonb(t) ORDER BY t.allocation_id,t.generation) FROM billing_pilot_allocation_generations t WHERE workspace_id=${f.workspaceId}),'effects',(SELECT jsonb_agg(to_jsonb(t) ORDER BY t.id) FROM billing_pilot_capacity_effects t WHERE workspace_id=${f.workspaceId}),'original_operation',(SELECT to_jsonb(t) FROM advertising_operations t WHERE id=${f.operation}),'original_steps',(SELECT jsonb_agg(to_jsonb(t) ORDER BY t.ordinal) FROM advertising_operation_steps t WHERE operation_id=${f.operation}))::text,'sha256'),'hex') AS hash`;
        return row.hash;
      };
      const before = await digest(),
        stop = await confirm(f, await review(f));
      expect(await completePause(f, stop.id)).toMatchObject({
        remotePauseConfirmed: true,
        deliveryOrSpendStopped: false,
      });
      expect(await digest()).toBe(before);
      const [held] =
        await h.client`SELECT count(*)::int AS count FROM billing_pilot_reservations WHERE workspace_id=${f.workspaceId} AND state='held'`;
      expect(held.count).toBeGreaterThan(0);
    });
    it("serialized original handles and structural observation tickets cannot append producer completion facts", async () => {
      const f = await fixture(),
        count =
          await h.client`SELECT id FROM advertising_dispatch_terminal_receipts WHERE workspace_id=${f.workspaceId}`;
      await expect(
        h.db.transaction((tx) =>
          retainOriginalDispatchResultInTransaction(
            tx,
            cap(),
            JSON.parse(JSON.stringify(f.original)),
            { state: "confirmed", providerId: f.remoteCampaign },
          ),
        ),
      ).rejects.toMatchObject({ code: "FORBIDDEN" });
      await expect(
        h.db.transaction((tx) =>
          retainRemoteStopOwnerObservationInTransaction(
            tx,
            {} as Parameters<
              typeof retainRemoteStopOwnerObservationInTransaction
            >[1],
            null,
          ),
        ),
      ).rejects.toMatchObject({ code: "FORBIDDEN" });
      expect(
        await h.client`SELECT id FROM advertising_dispatch_terminal_receipts WHERE workspace_id=${f.workspaceId}`,
      ).toEqual(count);
    });
    it("an original owner GET finishing after genuine native lease expiry retains stale evidence only", async () => {
      const f = await fixture(),
        stop = await confirm(f, await review(f));
      const claim = await ownerTx(f, (tx, current) =>
        claimRemoteAdvertisingStopOwnerReadInTransaction(
          tx,
          current,
          f.campaign,
          "original-owner-read",
        ),
      );
      if (!claim) throw new Error("actual_owner_lease_required");
      const ticket = await ownerTx(f, (tx, current) =>
        beginRemoteStopOwnerObservationInTransaction(tx, current, claim),
      );
      const proof = await f.provider.readCampaign({
        token: "controlled-stop31-management-token",
        accountId: f.remoteAccount,
        campaignId: f.remoteCampaign,
        signal: new AbortController().signal,
      });
      await h.client`UPDATE advertising_stop_intents SET lease_expires_at=clock_timestamp()-interval '1 second' WHERE id=${stop.id}`;
      expect(
        await h.db.transaction((tx) =>
          retainRemoteStopOwnerObservationInTransaction(
            tx,
            ticket,
            proof.target,
          ),
        ),
      ).toMatchObject({
        authoritative: false,
        remotePauseConfirmed: false,
        deliveryOrSpendStopped: false,
      });
      const [row] =
        await h.client`SELECT authoritative,original_dispatches_quiescent FROM advertising_stop_observations WHERE stop_id=${stop.id}`;
      expect(row).toEqual({
        authoritative: false,
        original_dispatches_quiescent: false,
      });
      expect(
        await ownerTx(f, (tx, current) =>
          getRemoteAdvertisingStopForOwnerInTransaction(
            tx,
            current,
            f.campaign,
          ),
        ),
      ).toMatchObject({ remotePauseConfirmed: false });
    });
    it("a failed later GET preserves the actual previous PAUSED observation as history without current finality", async () => {
      const f = await fixture(),
        stop = await confirm(f, await review(f)),
        prior = await completePause(f, stop.id);
      const runtime = createRemoteAdvertisingStopRuntime({
        db: h.db,
        keyring: keys,
        provider: createMetaStopProvider(
          { appId: "controlled-app", appSecret: "controlled-secret" },
          async () =>
            Response.json(
              { error: "controlled read failure" },
              { status: 503 },
            ),
        ),
      });
      expect(
        await runtime.reconcile(f.owner.actor, f.workspaceId, f.campaign),
      ).toMatchObject({
        remotePauseConfirmed: false,
        status: {
          configuredStatus: "PAUSED",
          configuredStatusObservedAt: prior?.configuredStatusObservedAt,
          originalDispatchesQuiescent: true,
          remotePauseConfirmed: false,
          manualResolutionRequired: true,
        },
      });
      expect(
        f.calls.filter(
          (c) => c.method === "POST" && c.path === `/v26.0/${f.remoteCampaign}`,
        ),
      ).toHaveLength(1);
    });
    it("racing an actual local cancellation against the first remote-stop decision leaves one authority and no pause write", async () => {
      const f = await fixture("error"),
        before = await currentVersions(f),
        r = await review(f);
      const [cancelled, confirmed] = await Promise.allSettled([
        localCancel(f, { database: dbB, expected: before }),
        confirm(f, r, randomUUID(), h.db),
      ]);
      // Both clients take the same workspace/connection/account/campaign lock
      // order, so exactly one decision commits and the other sees it.
      expect(
        [cancelled, confirmed].filter(
          (outcome) => outcome.status === "fulfilled",
        ),
      ).toHaveLength(1);
      const [campaign] =
        await h.client`SELECT cancellation_state,remote_stop_required,stop_state,current_stop_id,revision::text AS revision,intent_generation::text AS intent_generation FROM advertising_campaigns WHERE id=${f.campaign}`;
      const [stops] =
        await h.client`SELECT count(*)::int AS count FROM advertising_stop_intents WHERE workspace_id=${f.workspaceId}`;
      const [cancellations] =
        await h.client`SELECT count(*)::int AS count FROM advertising_local_cancellations WHERE workspace_id=${f.workspaceId}`;
      expect(stops.count + cancellations.count).toBe(1);
      expect(Number(campaign.revision)).toBe(before.revision + 1);
      expect(Number(campaign.intent_generation)).toBe(
        before.intentGeneration + 1,
      );
      if (cancelled.status === "fulfilled") {
        expect(cancelled.value).toMatchObject({
          cancellationState: "local_cancelled",
          remoteStop: "required",
          remotePaused: false,
          replayed: false,
        });
        expect(confirmed.status).toBe("rejected");
        expect((confirmed as PromiseRejectedResult).reason).toMatchObject({
          code: "CONFLICT",
        });
        expect(stops.count).toBe(0);
        expect(campaign).toMatchObject({
          cancellation_state: "local_cancelled",
          remote_stop_required: true,
          stop_state: "none",
          current_stop_id: null,
        });
      } else {
        expect(cancelled.status).toBe("rejected");
        expect((cancelled as PromiseRejectedResult).reason).toMatchObject({
          code: "CONFLICT",
        });
        expect(confirmed.status).toBe("fulfilled");
        expect(cancellations.count).toBe(0);
        expect(campaign).toMatchObject({
          cancellation_state: "none",
          remote_stop_required: false,
          stop_state: "requested",
        });
        expect(campaign.current_stop_id).toBeTruthy();
      }
      // A committed decision is not yet a provider write; nothing recreates the
      // existing campaign.
      expect(pauseWrites(f)).toHaveLength(0);
      expect(creations(f)).toHaveLength(1);
    });
    it("a committed local cancellation rejects the prepared stop review, and the still required remote pause then issues exactly one PAUSED write", async () => {
      const f = await fixture("error"),
        stale = await review(f);
      const cancelled = await localCancel(f);
      expect(cancelled).toMatchObject({
        cancellationState: "local_cancelled",
        remoteStop: "required",
        remotePaused: false,
      });
      await expect(confirm(f, stale, randomUUID())).rejects.toMatchObject({
        code: "CONFLICT",
      });
      await noStopRows(f);
      // Existing remote effects still need an explicit stop, from a fresh review.
      const fresh = await review(f),
        stop = await confirm(f, fresh);
      expect(stop).toMatchObject({
        recorded: true,
        remotePauseConfirmed: false,
        deliveryOrSpendStopped: false,
      });
      expect(pauseWrites(f)).toHaveLength(0);
      expect(await completePause(f, stop.id)).toMatchObject({
        state: "configured_paused_observed",
        remotePauseConfirmed: true,
        originalDispatchesQuiescent: true,
        deliveryOrSpendStopped: false,
      });
      expect(pauseWrites(f)).toHaveLength(1);
      const [written] = pauseWrites(f);
      expect(written.body).toContain("status=PAUSED");
      const [campaign] =
        await h.client`SELECT cancellation_state,remote_stop_required FROM advertising_campaigns WHERE id=${f.campaign}`;
      expect(campaign).toEqual({
        cancellation_state: "local_cancelled",
        remote_stop_required: true,
      });
      expect(creations(f)).toHaveLength(1);
    });
    it("stale and fresh local cancellation after a confirmed pause preserve the immutable receipt and observation without another write", async () => {
      const f = await fixture("error"),
        before = await currentVersions(f),
        stop = await confirm(f, await review(f));
      expect(await completePause(f, stop.id)).toMatchObject({
        state: "configured_paused_observed",
        remotePauseConfirmed: true,
        originalDispatchesQuiescent: true,
        deliveryOrSpendStopped: false,
      });
      const receipts =
        await h.client`SELECT r.id,r.outcome,r.provider_id FROM advertising_dispatch_reservations d JOIN advertising_dispatch_terminal_receipts r ON r.reservation_id=d.id WHERE d.stop_id=${stop.id}`;
      const observations =
        await h.client`SELECT id,authoritative,original_dispatches_quiescent,configured_status FROM advertising_stop_observations WHERE stop_id=${stop.id}`;
      // Versions captured before the stop decision are now stale.
      await expect(localCancel(f, { expected: before })).rejects.toMatchObject({
        code: "CONFLICT",
      });
      expect(
        await h.client`SELECT id FROM advertising_local_cancellations WHERE workspace_id=${f.workspaceId}`,
      ).toHaveLength(0);
      expect(await localCancel(f)).toMatchObject({
        cancellationState: "local_cancelled",
        remoteStop: "required",
        remotePaused: false,
      });
      // The original write and its evidence are neither repeated nor rewritten.
      expect(pauseWrites(f)).toHaveLength(1);
      expect(creations(f)).toHaveLength(1);
      expect(
        await h.client`SELECT r.id,r.outcome,r.provider_id FROM advertising_dispatch_reservations d JOIN advertising_dispatch_terminal_receipts r ON r.reservation_id=d.id WHERE d.stop_id=${stop.id}`,
      ).toEqual(receipts);
      expect(
        await h.client`SELECT id,authoritative,original_dispatches_quiescent,configured_status FROM advertising_stop_observations WHERE stop_id=${stop.id}`,
      ).toEqual(observations);
      // The current decision is superseded by the local cancellation, so public
      // truth is manual resolution and never a reissued confirmation.
      expect(
        await ownerTx(f, (tx, current) =>
          getRemoteAdvertisingStopForOwnerInTransaction(
            tx,
            current,
            f.campaign,
          ),
        ),
      ).toMatchObject({
        state: "superseded",
        remotePauseConfirmed: false,
        manualResolutionRequired: true,
        deliveryOrSpendStopped: false,
      });
      const runtime = createRemoteAdvertisingStopRuntime({
          db: h.db,
          keyring: keys,
          provider: f.provider,
        }),
        reads = f.calls.length;
      expect(await runtime.run(cap(), stop.id)).toMatchObject({
        processed: false,
        reason: "busy_or_superseded",
      });
      expect(f.calls).toHaveLength(reads);
    });
    it("a lost PAUSED transport is recorded unknown and a restarted worker may only look up, never certify it", async () => {
      const f = await fixture("error");
      f.setPauseFailure("transport");
      const runtime = createRemoteAdvertisingStopRuntime({
          db: h.db,
          keyring: keys,
          provider: f.provider,
        }),
        stop = await confirm(f, await review(f));
      expect(await runtime.run(cap(), stop.id)).toMatchObject({
        processed: true,
        remotePauseConfirmed: false,
        originalDispatchesQuiescent: false,
        deliveryOrSpendStopped: false,
      });
      expect(pauseWrites(f)).toHaveLength(1);
      const [receipt] =
        await h.client`SELECT r.outcome,r.provider_id,d.source_kind FROM advertising_dispatch_reservations d JOIN advertising_dispatch_terminal_receipts r ON r.reservation_id=d.id WHERE d.stop_id=${stop.id}`;
      expect(receipt).toEqual({
        outcome: "unknown",
        provider_id: null,
        source_kind: "pause",
      });
      // The controlled campaign starts PAUSED, so an observed PAUSED alone must
      // never certify the unknown original write.
      expect(
        await runtime.status(f.owner.actor, f.workspaceId, f.campaign),
      ).toMatchObject({
        configuredStatus: "PAUSED",
        remotePauseConfirmed: false,
        originalDispatchesQuiescent: false,
        manualResolutionRequired: true,
      });
      // A restarted process inherits the durable decision and may only read.
      f.setPauseFailure("none");
      const restarted = createRemoteAdvertisingStopRuntime({
          db: h.db,
          keyring: keys,
          provider: f.provider,
        }),
        reads = f.calls.length;
      expect(await restarted.run(cap(), stop.id)).toMatchObject({
        processed: true,
        authoritative: true,
        remotePauseConfirmed: false,
        originalDispatchesQuiescent: false,
        deliveryOrSpendStopped: false,
      });
      // One lookup and no second write; the read PAUSED is still not proof.
      expect(f.calls.slice(reads)).toEqual([
        { path: `/v26.0/${f.remoteCampaign}`, method: "GET", body: "" },
      ]);
      expect(pauseWrites(f)).toHaveLength(1);
      const claim = await service(f, (tx, ctx) =>
        claimRemoteAdvertisingStopInTransaction(tx, ctx, {
          stopId: stop.id,
          workerId: "restarted-readonly",
          leaseMs: 60000,
        }),
      );
      expect(claim).toMatchObject({ mode: "read" });
      const [persisted] =
        await h.client`SELECT state,remote_campaign_id FROM advertising_stop_intents WHERE id=${stop.id}`;
      expect(persisted).toEqual({
        state: "manual_resolution_required",
        remote_campaign_id: f.remoteCampaign,
      });
      expect(
        await h.client`SELECT original_dispatches_quiescent FROM advertising_stop_observations WHERE stop_id=${stop.id}`,
      ).toEqual([
        { original_dispatches_quiescent: false },
        { original_dispatches_quiescent: false },
      ]);
      expect(
        await ownerTx(f, (tx, current) =>
          getRemoteAdvertisingStopForOwnerInTransaction(
            tx,
            current,
            f.campaign,
          ),
        ),
      ).toMatchObject({
        state: "manual_resolution_required",
        configuredStatus: "PAUSED",
        remotePauseConfirmed: false,
        manualResolutionRequired: true,
        deliveryOrSpendStopped: false,
      });
      expect(creations(f)).toHaveLength(1);
    });
    it("a completed pause stays quiescent, replays idempotently and keeps the exact Performance placement without a new creation", async () => {
      const f = await fixture(),
        key = randomUUID(),
        r = await review(f),
        stop = await confirm(f, r, key);
      expect(await completePause(f, stop.id)).toMatchObject({
        id: stop.id,
        state: "configured_paused_observed",
        configuredStatus: "PAUSED",
        remotePauseConfirmed: true,
        originalDispatchesQuiescent: true,
        deliveryOrSpendStopped: false,
      });
      const [observation] =
        await h.client`SELECT authoritative,original_dispatches_quiescent,configured_status,(quiescence_checked_at IS NOT NULL) AS quiescence_checked FROM advertising_stop_observations WHERE stop_id=${stop.id}`;
      expect(observation).toEqual({
        authoritative: true,
        original_dispatches_quiescent: true,
        configured_status: "PAUSED",
        quiescence_checked: true,
      });
      const evidence = await placement(f);
      expect(evidence).toEqual({
        ordinal: 0,
        provider_id: f.remoteCampaign,
        operation_id: f.operation,
      });
      // The command replay is idempotent: the same decision, no second write.
      expect(await confirm(f, r, key)).toMatchObject({
        id: stop.id,
        intentGeneration: stop.intentGeneration,
        replayed: true,
        deliveryOrSpendStopped: false,
      });
      const runtime = createRemoteAdvertisingStopRuntime({
          db: h.db,
          keyring: keys,
          provider: f.provider,
        }),
        reads = f.calls.length;
      expect(await runtime.run(cap(), stop.id)).toMatchObject({
        processed: true,
        remotePauseConfirmed: true,
        originalDispatchesQuiescent: true,
        deliveryOrSpendStopped: false,
      });
      expect(f.calls.slice(reads).map((call) => call.method)).toEqual(["GET"]);
      expect(pauseWrites(f)).toHaveLength(1);
      expect(
        await runtime.status(f.owner.actor, f.workspaceId, f.campaign),
      ).toMatchObject({
        state: "configured_paused_observed",
        remoteCampaignId: f.remoteCampaign,
        configuredStatus: "PAUSED",
        remotePauseConfirmed: true,
        originalDispatchesQuiescent: true,
        manualResolutionRequired: false,
        deliveryOrSpendStopped: false,
      });
      // Performance still resolves the same persisted account placement and the
      // stop created no second remote campaign.
      const linkage = await performanceLinkage(f);
      expect(linkage).toMatchObject({
        sourceId: f.account,
        provider: "meta",
        externalAccountId: `act_${f.remoteAccount}`,
        apiVersion: "v26.0",
        reportingTimeZone: "UTC",
      });
      const [connection] =
        await h.client`SELECT connection_revision::text AS revision FROM advertising_connections WHERE id=${f.connection}`;
      expect(linkage?.connectionVersion).toBe(connection.revision);
      expect(await placement(f)).toEqual(evidence);
      expect(creations(f)).toHaveLength(1);
      expect(
        await h.client`SELECT count(*)::int AS count FROM advertising_stop_intents WHERE workspace_id=${f.workspaceId}`,
      ).toEqual([{ count: 1 }]);
    });
  },
);
