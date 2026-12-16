import { createHash, randomUUID } from "node:crypto";
import { sql } from "drizzle-orm";
import {
  afterAll,
  beforeAll,
  beforeEach,
  describe,
  expect,
  it,
  vi,
} from "vitest";
import { appendAuditReturningId } from "@/lib/audit";
import type { AppDb } from "@/lib/db";
import {
  openResearchFixture,
  type ResearchFixture,
} from "@/modules/intelligence/infrastructure/pilot-research-protocol.test-fixture";
import type { MetricsSourceBinding } from "@/modules/performance/infrastructure/source-configuration";
import { inspectCredentialMetadataForOwner } from "@/modules/publishing/infrastructure/credential-metadata-reference";
import { createCredentialVault } from "@/modules/publishing/infrastructure/credential-vault";
import { applyAdvertisingMetricsNativeCandidate } from "@/test/advertising-metrics-native-candidate";
import { createAdvertisingMetricsMetadataRefresher } from "./metrics-metadata";
import { createAdvertisingMetricsOwner } from "./metrics-owner";
import { advertisingMetricsMetadataEvidence } from "./schema";

const url = process.env.PUBLISHING_CREDENTIAL_TEST_DATABASE_URL;
if (process.env.PUBLISHING_CREDENTIAL_NATIVE_REQUIRED === "true" && !url)
  throw new Error("PUBLISHING_CREDENTIAL_TEST_DATABASE_URL_required");

describe.skipIf(!url)("real bounded read-only Meta metadata authority", () => {
  let h: ResearchFixture;
  let keysAvailable = true,
    keyReads = 0;
  const keyring = {
    getKey: async () => {
      keyReads++;
      return keysAvailable ? new Uint8Array(32).fill(72) : null;
    },
  };
  beforeAll(async () => {
    if (!url) throw new Error("owned database required");
    h = await openResearchFixture(url);
    await applyAdvertisingMetricsNativeCandidate(h);
  }, 120_000);
  beforeEach(() => {
    keysAvailable = true;
    keyReads = 0;
    vi.stubEnv("META_ADS_API_VERSION", "v26.0");
    vi.stubEnv("PERFORMANCE_META_METRICS_POLICY", "meta-insights-v26-20261115");
  });
  afterAll(async () => {
    vi.unstubAllEnvs();
    if (h) await h.close();
  });

  async function fixture(scopes = ["ads_read"]) {
    const owner = await h.ownerFixture(),
      accountId = randomUUID(),
      connectionId = randomUUID();
    const binding = {
      provider: "meta",
      purpose: "advertising",
      subjectRef: `private-origin-${randomUUID()}`,
    } as const;
    const vault = createCredentialVault(keyring, {
      activeKeyId: "metadata-native-v1",
    });
    const stored = await h.db.transaction((tx) =>
      vault.withAuthorizedTransaction(
        tx,
        owner.owner.actor,
        owner.workspaceId,
        "owner",
        ({ vault }) =>
          vault.store(binding, {
            accessToken: "controlled-read-only-token",
            refreshToken: null,
            scopes,
            expiresAt: new Date(Date.now() + 3_600_000).toISOString(),
          }),
      ),
    );
    const externalAccountId = `act_${BigInt(`0x${randomUUID().slice(0, 8)}`).toString()}`;
    await h.client`INSERT INTO advertising_connections(id,workspace_id,provider,provider_connection_subject,secret_ref,state,last_verified_at) VALUES(${connectionId},${owner.workspaceId},'meta',${randomUUID()},${stored.credentialRef},'connected',clock_timestamp())`;
    await h.client`INSERT INTO advertising_accounts(id,workspace_id,connection_id,provider,external_account_id,name,currency,minor_unit_exponent,provider_timezone,state,verified_at) VALUES(${accountId},${owner.workspaceId},${connectionId},'meta',${externalAccountId},'Controlled existing account','AUD',2,'UTC','error',clock_timestamp())`;
    const request = {
      actor: owner.owner.actor,
      workspaceId: owner.workspaceId,
      accountId,
    };
    const response = (overrides: Record<string, unknown> = {}) =>
      Response.json({
        id: externalAccountId,
        account_status: 1,
        currency: "AUD",
        timezone_name: "Australia/Sydney",
        ...overrides,
      });
    return {
      owner,
      accountId,
      connectionId,
      binding,
      vault,
      stored,
      externalAccountId,
      request,
      response,
    };
  }
  async function evidence(x: Awaited<ReturnType<typeof fixture>>) {
    const [row] =
      await h.client`SELECT count(*)::int AS count FROM advertising_metrics_metadata_evidence WHERE workspace_id=${x.owner.workspaceId}`;
    return row.count;
  }
  async function pin(x: Awaited<ReturnType<typeof fixture>>) {
    const value = await h.db.transaction((tx) =>
      createAdvertisingMetricsOwner({ keyring }).inspectSetupForOwner({
        tx,
        ...x.request,
      }),
    );
    if (!value) throw new Error("genuine_metadata_setup_required");
    return {
      ...value,
      workspaceId: x.owner.workspaceId,
      sourceId: randomUUID(),
      configurationRevision: 1,
    } as MetricsSourceBinding;
  }
  const refresh = (
    x: Awaited<ReturnType<typeof fixture>>,
    transport: typeof fetch = async () => x.response(),
    options: { db?: AppDb; budgetMs?: number } = {},
  ) =>
    createAdvertisingMetricsMetadataRefresher({
      db: options.db ?? h.db,
      keyring,
      transport,
      budgetMs: options.budgetMs,
    }).refresh(x.request);

  it("binds exact native owner/account/credential facts while preserving the Advertising gate and immutable history", async () => {
    const x = await fixture();
    await refresh(x);
    const binding = await pin(x);
    expect(binding).toMatchObject({
      provider: "meta",
      reportingTimeZone: "Australia/Sydney",
    });
    const [account] =
      await h.client`SELECT state,account_revision::text AS revision,capabilities FROM advertising_accounts WHERE id=${x.accountId}`;
    expect(account).toEqual({
      state: "error",
      revision: "2",
      capabilities: {},
    });
    for (const statement of [
      "UPDATE advertising_metrics_metadata_evidence SET response_hash=repeat('0',64)",
      "DELETE FROM advertising_metrics_metadata_evidence",
      "TRUNCATE advertising_metrics_metadata_evidence CASCADE",
    ]) {
      await expect(h.client.unsafe(statement)).rejects.toMatchObject({
        code: "55000",
      });
    }
    expect(await evidence(x)).toBe(1);
    const [quota] =
      await h.client`SELECT count(*)::int AS count FROM billing_pilot_reservations WHERE workspace_id=${x.owner.workspaceId}`;
    expect(quota.count).toBe(0);
  });

  it("normalizes valid uppercase workspace/account selectors before private credential binding", async () => {
    const x = await fixture();
    const result = await createAdvertisingMetricsMetadataRefresher({
      db: h.db,
      keyring,
      transport: async () => x.response(),
    }).refresh({
      ...x.request,
      workspaceId: x.request.workspaceId.toUpperCase(),
      accountId: x.request.accountId.toUpperCase(),
    });
    expect(result).toMatchObject({
      accountId: x.accountId,
      availability: "available",
    });
  });

  it("checks member read validity without decrypting and expires proof under the real database clock", async () => {
    const x = await fixture();
    await refresh(x);
    const binding = await pin(x),
      member = await h.ownerFixture();
    await h.client`INSERT INTO identity_memberships(workspace_id,user_id) VALUES(${x.owner.workspaceId},${member.actor.userId})`;
    keysAvailable = false;
    const before = keyReads;
    const port = createAdvertisingMetricsOwner({ keyring });
    const verify = (configuredBy = x.owner.actor.userId) =>
      h.db.transaction((tx) =>
        port.verifyBindingForMember({
          tx,
          actor: member.owner.actor,
          workspaceId: x.owner.workspaceId,
          configuredBy,
          binding,
        }),
      );
    expect(await verify()).toBe(true);
    expect(keyReads).toBe(before);
    expect(await verify(member.actor.userId)).toBe(false);
    await h.client`SELECT pg_sleep(0.02)`;
    const shortPolicy = createAdvertisingMetricsOwner({
      keyring,
      metadataMaxAgeMs: 1,
    });
    expect(
      await h.db.transaction((tx) =>
        shortPolicy.verifyBindingForMember({
          tx,
          actor: member.owner.actor,
          workspaceId: x.owner.workspaceId,
          configuredBy: x.owner.actor.userId,
          binding,
        }),
      ),
    ).toBe(false);
    expect(keyReads).toBe(before);
  });

  it("rejects a forged fingerprint and a nullable proof matrix, then proves the actual deferred completion barrier", async () => {
    const x = await fixture();
    async function attempt(
      patch: Partial<typeof advertisingMetricsMetadataEvidence.$inferInsert>,
    ) {
      try {
        await h.db.transaction(async (tx) => {
          const metadata = await inspectCredentialMetadataForOwner({
            tx,
            actor: x.owner.owner.actor,
            workspaceId: x.owner.workspaceId,
            binding: {
              credentialRef: x.stored.credentialRef,
              provider: "meta",
              purpose: "advertising",
            },
          });
          if (!metadata) throw new Error("actual_metadata_required");
          const [source] = await tx.execute(
            sql`select c.provider_connection_subject as subject,clock_timestamp()::text as observed_at from advertising_connections c where c.workspace_id=${x.owner.workspaceId} and c.id=${x.connectionId}`,
          );
          const id = randomUUID();
          const auditId = await appendAuditReturningId(tx, {
            workspaceId: x.owner.owner.workspaceId,
            actorUserId: x.owner.owner.actor.userId,
            actorKind: "user",
            action: "advertising.metrics.metadata_refreshed",
            targetType: "account",
            targetId: x.accountId,
            metadata: { evidence_id: id },
          });
          await tx.insert(advertisingMetricsMetadataEvidence).values({
            id,
            workspaceId: x.owner.workspaceId,
            accountId: x.accountId,
            accountRevision: 2,
            connectionId: x.connectionId,
            connectionRevision: 1,
            connectionSubjectHash: createHash("sha256")
              .update(String(source.subject))
              .digest("hex"),
            initiatorUserId: x.owner.actor.userId,
            credentialFingerprint: metadata.fingerprint,
            externalAccountId: x.externalAccountId,
            apiVersion: "v26.0",
            availability: "available",
            reason: null,
            httpStatus: 200,
            providerStatus: 1,
            reportingTimeZone: "Australia/Sydney",
            currency: "AUD",
            responseHash: "a".repeat(64),
            auditId,
            verifiedAt: new Date(String(source.observed_at)),
            ...patch,
          });
        });
        throw new Error("negative_control_was_accepted");
      } catch (error) {
        let current: unknown = error;
        for (let i = 0; i < 8 && current && typeof current === "object"; i++) {
          if ("code" in current && current.code === "23514")
            return current as {
              code: string;
              constraint_name?: string;
              message: string;
            };
          current = "cause" in current ? current.cause : null;
        }
        throw error;
      }
    }
    expect(
      (await attempt({ credentialFingerprint: "0".repeat(64) })).message,
    ).toContain("Invalid readonly Metrics metadata admission");
    expect((await attempt({ providerStatus: null })).constraint_name).toBe(
      "ads_metrics_metadata_state_ck",
    );
    expect((await attempt({})).message).toContain(
      "Readonly Metrics metadata account revision mismatch",
    );
    expect(await evidence(x)).toBe(0);
    expect((await refresh(x)).availability).toBe("available");
  });

  it("rejects foreign access, missing keys and actual absent ads_read before HTTP", async () => {
    const x = await fixture(),
      foreign = await h.ownerFixture(),
      transport = vi.fn(async () => x.response());
    const service = createAdvertisingMetricsMetadataRefresher({
      db: h.db,
      keyring,
      transport,
    });
    await expect(
      service.refresh({ ...x.request, actor: foreign.owner.actor }),
    ).rejects.toMatchObject({ code: "NOT_FOUND" });
    keysAvailable = false;
    await expect(service.refresh(x.request)).rejects.toMatchObject({
      code: "PROVIDER_UNAVAILABLE",
    });
    keysAvailable = true;
    const missing = await fixture(["ads_management"]);
    await expect(refresh(missing, transport)).rejects.toMatchObject({
      code: "PROVIDER_UNAVAILABLE",
    });
    expect(transport).not.toHaveBeenCalled();
    expect(await evidence(x)).toBe(0);
    expect(await evidence(missing)).toBe(0);
  });

  it("does not turn wrong-target, invalid-timezone or unknown transport responses into evidence", async () => {
    const x = await fixture();
    for (const transport of [
      async () => x.response({ id: "act_0" }),
      async () => x.response({ timezone_name: "Unknown/Zone" }),
      async () => x.response({ timezone_name: "+11:00" }),
      async () => {
        throw new Error("controlled_unknown_transport");
      },
    ]) {
      await expect(refresh(x, transport)).rejects.toMatchObject({
        code: "PROVIDER_UNAVAILABLE",
      });
      expect(await evidence(x)).toBe(0);
    }
  });

  it("records a known unavailable result and fences the former configured binding without fabricating zero metrics", async () => {
    const x = await fixture();
    await refresh(x);
    const binding = await pin(x);
    expect(
      await refresh(x, async () => new Response(null, { status: 403 })),
    ).toMatchObject({ availability: "unavailable", accountRevision: 3 });
    expect(await evidence(x)).toBe(2);
    expect(
      await h.db.transaction((tx) =>
        createAdvertisingMetricsOwner({ keyring }).verifyBindingForMember({
          tx,
          actor: x.owner.owner.actor,
          workspaceId: x.owner.workspaceId,
          configuredBy: x.owner.actor.userId,
          binding,
        }),
      ),
    ).toBe(false);
    expect(
      await h.db.transaction((tx) =>
        createAdvertisingMetricsOwner({ keyring }).inspectSetupForOwner({
          tx,
          ...x.request,
        }),
      ),
    ).toBeNull();
  });

  it("rejects an in-flight owner transfer and requires the successor owner's explicit fresh proof", async () => {
    const x = await fixture(),
      next = await h.ownerFixture();
    await expect(
      refresh(x, async () => {
        await h.client.begin(async (tx) => {
          await tx`INSERT INTO identity_memberships(workspace_id,user_id) VALUES(${x.owner.workspaceId},${next.actor.userId})`;
          await tx`UPDATE identity_workspaces SET owner_user_id=${next.actor.userId} WHERE id=${x.owner.workspaceId}`;
          await tx`DELETE FROM identity_memberships WHERE workspace_id=${x.owner.workspaceId} AND user_id=${x.owner.actor.userId}`;
        });
        return x.response();
      }),
    ).rejects.toMatchObject({ code: "NOT_FOUND" });
    expect(await evidence(x)).toBe(0);
    const value = await createAdvertisingMetricsMetadataRefresher({
      db: h.db,
      keyring,
      transport: async () => x.response(),
    }).refresh({ ...x.request, actor: next.owner.actor });
    expect(value.availability).toBe("available");
    expect(
      await h.db.transaction((tx) =>
        createAdvertisingMetricsOwner({ keyring }).inspectSetupForOwner({
          tx,
          actor: next.owner.actor,
          workspaceId: x.owner.workspaceId,
          accountId: x.accountId,
        }),
      ),
    ).not.toBeNull();
  });

  it("rejects an in-flight credential replacement and requires proof for the new actual fingerprint", async () => {
    const x = await fixture();
    await expect(
      refresh(x, async () => {
        await h.db.transaction((tx) =>
          x.vault.withAuthorizedTransaction(
            tx,
            x.owner.owner.actor,
            x.owner.workspaceId,
            "owner",
            ({ vault }) =>
              vault.replace(x.binding, x.stored.credentialRef, 1, {
                accessToken: "controlled-new-read-token",
                refreshToken: null,
                scopes: ["ads_read"],
                expiresAt: new Date(Date.now() + 3_600_000).toISOString(),
              }),
          ),
        );
        return x.response();
      }),
    ).rejects.toMatchObject({ code: "CONFLICT" });
    expect(await evidence(x)).toBe(0);
    expect((await refresh(x)).availability).toBe("available");
  });

  it("serializes two readonly refreshes against the original captured account revision", async () => {
    const x = await fixture();
    let arrived = 0;
    let release!: () => void;
    const gate = new Promise<void>((yes) => {
      release = yes;
    });
    const transport = async () => {
      if (++arrived === 2) release();
      await gate;
      return x.response();
    };
    const result = await Promise.allSettled([
      refresh(x, transport),
      refresh(x, transport),
    ]);
    expect(result.filter((x) => x.status === "fulfilled")).toHaveLength(1);
    expect(result.filter((x) => x.status === "rejected")).toHaveLength(1);
    expect(await evidence(x)).toBe(1);
  });

  it("exhausts the real workspace lock budget before HTTP and before the blocking transaction is released", async () => {
    const x = await fixture();
    let release!: () => void, acquired!: () => void;
    let unlocked = false;
    const held = new Promise<void>((yes) => {
        release = yes;
      }),
      ready = new Promise<void>((yes) => {
        acquired = yes;
      });
    const blocker = h.db.transaction(async (tx) => {
      await tx.execute(
        sql`select id from identity_workspaces where id=${x.owner.workspaceId} for update`,
      );
      acquired();
      await held;
      unlocked = true;
    });
    await ready;
    const transport = vi.fn(async () => x.response());
    try {
      await expect(
        refresh(x, transport, { budgetMs: 80 }),
      ).rejects.toMatchObject({ code: "PROVIDER_UNAVAILABLE" });
      expect(unlocked).toBe(false);
      expect(transport).not.toHaveBeenCalled();
    } finally {
      release();
      await blocker;
    }
    expect(await evidence(x)).toBe(0);
  });

  it("checks the remaining invocation budget after a real capture commit acknowledgement", async () => {
    const x = await fixture(),
      transport = vi.fn(async () => x.response());
    let count = 0;
    const delayed = new Proxy(h.db, {
      get(target, property) {
        if (property === "transaction")
          return async (run: Parameters<AppDb["transaction"]>[0]) => {
            const value = await target.transaction(run);
            if (++count === 1) await new Promise((yes) => setTimeout(yes, 100));
            return value;
          };
        const value = Reflect.get(target, property, target);
        return typeof value === "function" ? value.bind(target) : value;
      },
    });
    await expect(
      refresh(x, transport, { db: delayed, budgetMs: 80 }),
    ).rejects.toMatchObject({ code: "PROVIDER_UNAVAILABLE" });
    expect(transport).not.toHaveBeenCalled();
    expect(await evidence(x)).toBe(0);
  });

  it("bounds an unending provider response body and creates no metadata evidence", async () => {
    const x = await fixture();
    await expect(
      refresh(
        x,
        async () =>
          new Response(new ReadableStream({ start() {} }), { status: 200 }),
        { budgetMs: 1200 },
      ),
    ).rejects.toMatchObject({ code: "PROVIDER_UNAVAILABLE" });
    expect(await evidence(x)).toBe(0);
  });
});
