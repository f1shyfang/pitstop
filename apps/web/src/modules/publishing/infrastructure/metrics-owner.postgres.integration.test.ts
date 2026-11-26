import { randomUUID } from "node:crypto";
import {
  afterAll,
  beforeAll,
  beforeEach,
  describe,
  expect,
  it,
  vi,
} from "vitest";
import type { AppTx } from "@/lib/db";
import {
  requireServiceWorkspaceInTransaction,
  type ServiceWorkspaceContext,
  serviceCapabilityForCli,
} from "@/lib/jobs/service";
import { createAdvertisingMetricsMetadataRefresher } from "@/modules/advertising/infrastructure/metrics-metadata";
import {
  createAdvertisingMetricsOwner,
  createReviewedMetaMetricsVersionPolicy,
} from "@/modules/advertising/infrastructure/metrics-owner";
import {
  openResearchFixture,
  type ResearchFixture,
} from "@/modules/intelligence/infrastructure/pilot-research-protocol.test-fixture";
import type {
  MetricsSourceBinding,
  OwnerMetricsSetupPort,
} from "@/modules/performance/infrastructure/source-configuration";
import { applyAdvertisingMetricsNativeCandidate } from "@/test/advertising-metrics-native-candidate";
import { createCredentialVault } from "./credential-vault";
import { createPublishingMetricsOwner } from "./metrics-owner";

const url = process.env.PUBLISHING_CREDENTIAL_TEST_DATABASE_URL;
if (process.env.PUBLISHING_CREDENTIAL_NATIVE_REQUIRED === "true" && !url)
  throw new Error("PUBLISHING_CREDENTIAL_TEST_DATABASE_URL_required");
const youtubeScopes = [
  "https://www.googleapis.com/auth/yt-analytics.readonly",
  "https://www.googleapis.com/auth/youtube.readonly",
];

describe.skipIf(!url)("concrete same-transaction metrics owner ports", () => {
  let h: ResearchFixture;
  let keyReads = 0;
  let keyAvailable = true;
  const keyring = {
    getKey: async () => {
      keyReads += 1;
      return keyAvailable ? new Uint8Array(32).fill(19) : null;
    },
  };
  beforeAll(async () => {
    if (!url) throw new Error("owned credential database required");
    h = await openResearchFixture(url);
    await applyAdvertisingMetricsNativeCandidate(h);
  }, 120_000);
  beforeEach(() => {
    keyReads = 0;
    keyAvailable = true;
    vi.stubEnv(
      "INTERNAL_JOB_TOKEN",
      "owned-metrics-token-000000000000000000000",
    );
    vi.stubEnv(
      "INTERNAL_JOB_SCOPES",
      "performance.jobs.run,advertising.jobs.run",
    );
    vi.stubEnv("META_ADS_API_VERSION", "v26.0");
    vi.stubEnv("PERFORMANCE_META_METRICS_POLICY", "meta-insights-v26-20261115");
  });
  afterAll(async () => {
    vi.unstubAllEnvs();
    if (h) await h.close();
  });

  async function fixture(provider: "youtube" | "meta", scopes?: string[]) {
    const owner = await h.ownerFixture();
    const accountId = randomUUID(),
      connectionId = randomUUID();
    const binding = {
      provider,
      purpose: provider === "youtube" ? "publishing" : "advertising",
      subjectRef: `original-private-${randomUUID()}`,
    } as const;
    const vault = createCredentialVault(keyring, { activeKeyId: "metrics-v1" });
    const stored = await h.db.transaction((tx) =>
      vault.withAuthorizedTransaction(
        tx,
        owner.owner.actor,
        owner.workspaceId,
        "owner",
        ({ vault }) =>
          vault.store(binding, {
            accessToken: "owned-metrics-ephemeral-token",
            refreshToken: "owned-refresh-token-never-projected",
            scopes:
              scopes ?? (provider === "youtube" ? youtubeScopes : ["ads_read"]),
            expiresAt: null,
          }),
      ),
    );
    if (provider === "youtube") {
      await h.client`INSERT INTO publishing_accounts(id,workspace_id,provider,provider_subject,display_name,status,granted_scopes,credential_id) VALUES(${accountId},${owner.workspaceId},'youtube',${`UC${randomUUID().replaceAll("-", "").slice(0, 22)}`},'Preexisting controlled owner account','connected',${youtubeScopes},${stored.credentialRef})`;
    } else {
      await h.client`INSERT INTO advertising_connections(id,workspace_id,provider,provider_connection_subject,secret_ref,state,last_verified_at) VALUES(${connectionId},${owner.workspaceId},'meta',${`private-origin-${randomUUID()}`},${stored.credentialRef},'connected',clock_timestamp())`;
      await h.client`INSERT INTO advertising_accounts(id,workspace_id,connection_id,provider,external_account_id,name,currency,minor_unit_exponent,provider_timezone,state,verified_at) VALUES(${accountId},${owner.workspaceId},${connectionId},'meta',${BigInt(`0x${randomUUID().slice(0, 8)}`).toString()},'Preexisting controlled ad account','AUD',2,'Australia/Sydney','connected',clock_timestamp())`;
    }
    async function refreshMetadata(actor = owner.owner.actor) {
      return createAdvertisingMetricsMetadataRefresher({
        db: h.db,
        keyring,
        transport: async () => {
          const [account] =
            await h.client`SELECT external_account_id FROM advertising_accounts WHERE id=${accountId}`;
          return Response.json({
            id: String(account.external_account_id),
            account_status: 1,
            currency: "AUD",
            timezone_name: "Australia/Sydney",
          });
        },
      }).refresh({ actor, workspaceId: owner.workspaceId, accountId });
    }
    if (provider === "meta" && (scopes ?? ["ads_read"]).includes("ads_read"))
      await refreshMetadata();
    const port =
      provider === "youtube"
        ? createPublishingMetricsOwner({ keyring })
        : createAdvertisingMetricsOwner({ keyring });
    async function setup() {
      return h.db.transaction((tx) =>
        port.inspectSetupForOwner({
          tx,
          actor: owner.owner.actor,
          workspaceId: owner.workspaceId,
          accountId,
        }),
      );
    }
    async function pin() {
      const value = await setup();
      if (!value) throw new Error("genuine_owner_setup_unavailable");
      return {
        ...value,
        workspaceId: owner.workspaceId,
        sourceId: randomUUID(),
        configurationRevision: 1,
      } as MetricsSourceBinding;
    }
    return {
      owner,
      accountId,
      connectionId,
      binding,
      stored,
      vault,
      port,
      setup,
      pin,
      refreshMetadata,
    };
  }
  async function context(
    tx: AppTx,
    x: Awaited<ReturnType<typeof fixture>>,
    initiatorUserId = x.owner.actor.userId,
  ) {
    return requireServiceWorkspaceInTransaction(
      tx,
      serviceCapabilityForCli("performance.jobs.run"),
      { workspaceId: x.owner.workspaceId, initiatorUserId },
      "owner",
    );
  }
  async function verify(
    x: Awaited<ReturnType<typeof fixture>>,
    pin: MetricsSourceBinding,
    port: OwnerMetricsSetupPort = x.port,
  ) {
    return h.db.transaction(async (tx) =>
      port.verifyBinding(tx, await context(tx, x), pin),
    );
  }

  for (const provider of ["youtube", "meta"] as const) {
    it(`${provider}: fences member reads with the actual configured owner and nonsecret credential revision`, async () => {
      const x = await fixture(provider),
        binding = await x.pin(),
        member = await h.ownerFixture();
      await h.client`INSERT INTO identity_memberships(workspace_id,user_id) VALUES(${x.owner.workspaceId},${member.actor.userId})`;
      const verifyMember = (configuredBy = x.owner.actor.userId) =>
        h.db.transaction((tx) =>
          x.port.verifyBindingForMember({
            tx,
            actor: member.owner.actor,
            workspaceId: x.owner.workspaceId,
            configuredBy,
            binding,
          }),
        );
      keyAvailable = false;
      const before = keyReads;
      expect(await verifyMember()).toBe(true);
      expect(await verifyMember(member.actor.userId)).toBe(false);
      expect(keyReads).toBe(before);
      keyAvailable = true;
      await h.db.transaction((tx) =>
        x.vault.withAuthorizedTransaction(
          tx,
          x.owner.owner.actor,
          x.owner.workspaceId,
          "owner",
          ({ vault }) => vault.revoke(x.binding, x.stored.credentialRef),
        ),
      );
      keyAvailable = false;
      const after = keyReads;
      expect(await verifyMember()).toBe(false);
      expect(keyReads).toBe(after);
    });
    it(`${provider}: lists bounded owner-scoped account options without decrypting or claiming Metrics permission`, async () => {
      const x = await fixture(provider);
      const second = randomUUID();
      if (provider === "youtube")
        await h.client`INSERT INTO publishing_accounts(id,workspace_id,provider,provider_subject,display_name,status,granted_scopes,credential_id) VALUES(${second},${x.owner.workspaceId},'youtube',${`UC${randomUUID().replaceAll("-", "").slice(0, 22)}`},'Second controlled channel','disabled',${youtubeScopes},${x.stored.credentialRef})`;
      else
        await h.client`INSERT INTO advertising_accounts(id,workspace_id,connection_id,provider,external_account_id,name,currency,minor_unit_exponent,provider_timezone,state,verified_at) VALUES(${second},${x.owner.workspaceId},${x.connectionId},'meta',${BigInt(`0x${randomUUID().slice(0, 8)}`).toString()},'Second controlled account','AUD',2,'Australia/Sydney','disconnected',clock_timestamp())`;
      keyAvailable = false;
      const before = keyReads;
      const page = (cursor: string | null = null) =>
        h.db.transaction((tx) =>
          x.port.listSetupOptionsForOwner({
            tx,
            actor: x.owner.owner.actor,
            workspaceId: x.owner.workspaceId,
            limit: 1,
            cursor,
          }),
        );
      const first = await page();
      expect(first.items).toHaveLength(1);
      expect(first.nextCursor).not.toBeNull();
      const next = await page(first.nextCursor);
      expect(next.items).toHaveLength(1);
      expect(next.nextCursor).toBeNull();
      expect(
        new Set([...first.items, ...next.items].map((x) => x.accountId)),
      ).toEqual(new Set([x.accountId, second]));
      expect(
        [...first.items, ...next.items].find((x) => x.accountId === second)
          ?.state,
      ).toBe("unavailable");
      expect(keyReads).toBe(before);
      expect(JSON.stringify([first, next])).not.toContain(
        x.stored.credentialRef,
      );
      const foreign = await h.ownerFixture();
      expect(
        (
          await h.db.transaction((tx) =>
            x.port.listSetupOptionsForOwner({
              tx,
              actor: foreign.owner.actor,
              workspaceId: foreign.workspaceId,
            }),
          )
        ).items,
      ).toHaveLength(0);
      await expect(
        h.db.transaction((tx) =>
          x.port.listSetupOptionsForOwner({
            tx,
            actor: foreign.owner.actor,
            workspaceId: x.owner.workspaceId,
          }),
        ),
      ).rejects.toMatchObject({ code: "NOT_FOUND" });
    });
    it(`${provider}: setup verifies actual payload grants; commit verification never decrypts`, async () => {
      const x = await fixture(provider),
        pin = await x.pin();
      expect(JSON.stringify(pin)).not.toContain(x.stored.credentialRef);
      expect(JSON.stringify(pin)).not.toContain(x.binding.subjectRef);
      expect(JSON.stringify(pin)).not.toContain("ephemeral-token");
      const before = keyReads;
      keyAvailable = false;
      expect(await verify(x, pin)).toBe(true);
      expect(keyReads).toBe(before);
      keyAvailable = true;
      const result = await h.db.transaction(async (tx) =>
        x.port.resolve(tx, await context(tx, x), pin),
      );
      expect(result).toMatchObject({
        ...pin,
        accessToken: "owned-metrics-ephemeral-token",
        credentialExpiresAt: null,
      });
      expect(result).not.toHaveProperty("refreshToken");
    });

    it(`${provider}: actual vault scope mismatch blocks setup despite otherwise ready account metadata`, async () => {
      const x = await fixture(
        provider,
        provider === "youtube" ? [youtubeScopes[1]] : ["ads_management"],
      );
      expect(await x.setup()).toBeNull();
    });

    it(`${provider}: real credential replacement fences the original binding and requires new setup`, async () => {
      const x = await fixture(provider),
        pin = await x.pin();
      await h.db.transaction((tx) =>
        x.vault.withAuthorizedTransaction(
          tx,
          x.owner.owner.actor,
          x.owner.workspaceId,
          "owner",
          ({ vault }) =>
            vault.replace(x.binding, x.stored.credentialRef, 1, {
              accessToken: "owned-replaced-token",
              refreshToken: null,
              scopes: provider === "youtube" ? youtubeScopes : ["ads_read"],
              expiresAt: null,
            }),
        ),
      );
      expect(await verify(x, pin)).toBe(false);
      if (provider === "meta") await x.refreshMetadata();
      expect((await x.pin()).upstreamBindingRevision).not.toBe(
        pin.upstreamBindingRevision,
      );
      await h.db.transaction((tx) =>
        x.vault.withAuthorizedTransaction(
          tx,
          x.owner.owner.actor,
          x.owner.workspaceId,
          "owner",
          ({ vault }) => vault.revoke(x.binding, x.stored.credentialRef),
        ),
      );
      expect(await x.setup()).toBeNull();
      expect(await verify(x, pin)).toBe(false);
    });
  }

  it("binds the exact source/account/external identity and rejects foreign or forged service authority", async () => {
    const x = await fixture("youtube"),
      y = await fixture("youtube"),
      pin = await x.pin();
    expect(await verify(x, { ...pin, upstreamAccountId: y.accountId })).toBe(
      false,
    );
    expect(
      await verify(x, { ...pin, externalAccountId: "another-channel" }),
    ).toBe(false);
    await h.db.transaction(async (tx) => {
      const genuine = await context(tx, x);
      await expect(
        x.port.resolve(
          tx,
          {
            ...genuine,
            service: { purpose: "performance.jobs.run" },
          } as ServiceWorkspaceContext,
          pin,
        ),
      ).rejects.toMatchObject({ code: "FORBIDDEN" });
      const wrong = await requireServiceWorkspaceInTransaction(
        tx,
        serviceCapabilityForCli("advertising.jobs.run"),
        {
          workspaceId: x.owner.workspaceId,
          initiatorUserId: x.owner.actor.userId,
        },
        "owner",
      );
      await expect(x.port.resolve(tx, wrong, pin)).rejects.toMatchObject({
        code: "FORBIDDEN",
      });
    });
  });

  it("uses the persisted private credential subject after ownership transfer and rejects old initiator work", async () => {
    const x = await fixture("meta"),
      pin = await x.pin();
    const next = await h.ownerFixture();
    await h.client`INSERT INTO identity_memberships(workspace_id,user_id) VALUES(${x.owner.workspaceId},${next.actor.userId})`;
    await h.client`UPDATE identity_workspaces SET owner_user_id=${next.actor.userId} WHERE id=${x.owner.workspaceId}`;
    await h.client`DELETE FROM identity_memberships WHERE workspace_id=${x.owner.workspaceId} AND user_id=${x.owner.actor.userId}`;
    await expect(verify(x, pin)).rejects.toMatchObject({ code: "NOT_FOUND" });
    const value = await h.db.transaction(async (tx) =>
      x.port.resolve(tx, await context(tx, x, next.actor.userId), pin),
    );
    expect(value).toBeNull();
    await x.refreshMetadata(next.owner.actor);
    const nextSetup = await h.db.transaction((tx) =>
      x.port.inspectSetupForOwner({
        tx,
        actor: next.owner.actor,
        workspaceId: x.owner.workspaceId,
        accountId: x.accountId,
      }),
    );
    expect(nextSetup).not.toBeNull();
    expect(nextSetup?.upstreamBindingRevision).not.toBe(
      pin.upstreamBindingRevision,
    );
    const nextPin = { ...pin, ...nextSetup } as MetricsSourceBinding;
    const nextValue = await h.db.transaction(async (tx) =>
      x.port.resolve(tx, await context(tx, x, next.actor.userId), nextPin),
    );
    expect(nextValue?.accessToken).toBe("owned-metrics-ephemeral-token");
  });

  it("requires an explicit reviewed Meta policy and current nonfuture timezone metadata", async () => {
    const x = await fixture("meta"),
      pin = await x.pin();
    vi.stubEnv("PERFORMANCE_META_METRICS_POLICY", "");
    expect(await x.setup()).toBeNull();
    expect(await verify(x, pin)).toBe(false);
    expect(createReviewedMetaMetricsVersionPolicy().supports("v999.0")).toBe(
      false,
    );
    vi.stubEnv("PERFORMANCE_META_METRICS_POLICY", "meta-insights-v26-20261115");
    await h.client`UPDATE advertising_accounts SET verified_at=clock_timestamp()-interval '25 hours', account_revision=account_revision+1 WHERE id=${x.accountId}`;
    expect(await x.setup()).toBeNull();
    await h.client`UPDATE advertising_accounts SET verified_at=clock_timestamp()+interval '1 hour', account_revision=account_revision+1 WHERE id=${x.accountId}`;
    expect(await x.setup()).toBeNull();
    await h.client`UPDATE advertising_accounts SET verified_at=clock_timestamp(),provider_timezone='Unknown/Zone',account_revision=account_revision+1 WHERE id=${x.accountId}`;
    expect(await x.setup()).toBeNull();
  });
});
