import { randomUUID } from "node:crypto";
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
import type { Actor } from "@/lib/auth/actor";
import type { AppTx } from "@/lib/db";
import {
  type JobPurpose,
  requireServiceWorkspaceInTransaction,
  type ServiceWorkspaceContext,
  serviceCapabilityForCli,
} from "@/lib/jobs/service";
import {
  openResearchFixture,
  type ResearchFixture,
} from "@/modules/intelligence/infrastructure/pilot-research-protocol.test-fixture";
import type { KeyringPort } from "../application/ports";
import { createAdvertisingCredentialReference } from "./advertising-credential-reference";
import {
  createCredentialVault,
  type ReadOnlyServiceCredentialContext,
} from "./credential-vault";

const url = process.env.PUBLISHING_CREDENTIAL_TEST_DATABASE_URL;
if (process.env.PUBLISHING_CREDENTIAL_NATIVE_REQUIRED === "true" && !url)
  throw new Error("PUBLISHING_CREDENTIAL_TEST_DATABASE_URL_required");
const keys: KeyringPort = {
  getKey: async (id) =>
    id === "service-read-v1" ? new Uint8Array(32).fill(91) : null,
};
const scopes =
  "performance.jobs.run,advertising.jobs.run,publishing.jobs.run,creative.jobs.run,intelligence.jobs.run";

describe.skipIf(!url)(
  "same-AppTx purpose-bound read-only service vault",
  () => {
    let h: ResearchFixture;
    let owner: Awaited<ReturnType<ResearchFixture["ownerFixture"]>>;
    let successor: typeof owner;
    let foreign: typeof owner;
    beforeAll(async () => {
      if (!url) throw new Error("owned credential database required");
      h = await openResearchFixture(url);
    }, 120_000);
    beforeEach(async () => {
      vi.stubEnv(
        "INTERNAL_JOB_TOKEN",
        "owned-native-service-read-token-000000000000000000",
      );
      vi.stubEnv("INTERNAL_JOB_SCOPES", scopes);
      owner = await h.ownerFixture();
      successor = await h.ownerFixture();
      foreign = await h.ownerFixture();
      await h.client`INSERT INTO identity_memberships(workspace_id,user_id) VALUES(${owner.workspaceId},${successor.actor.userId})`;
    });
    afterAll(async () => {
      vi.unstubAllEnvs();
      if (h) await h.close();
    });

    async function store(
      input: {
        tenant?: typeof owner;
        purpose?: "publishing" | "advertising";
        grant?: string[];
        expiry?: string;
        subject?: string;
      } = {},
    ) {
      const tenant = input.tenant ?? owner;
      const binding = {
        provider: input.purpose === "publishing" ? "youtube" : "meta",
        purpose: input.purpose ?? "advertising",
        subjectRef: input.subject ?? `opaque-original-${randomUUID()}`,
      } as const;
      const record = await h.db.transaction((tx) =>
        createCredentialVault(keys, {
          activeKeyId: "service-read-v1",
        }).withAuthorizedTransaction(
          tx,
          tenant.owner.actor,
          tenant.workspaceId,
          "owner",
          ({ vault }) =>
            vault.store(binding, {
              accessToken: "owned-native-token-not-a-provider-credential",
              refreshToken: "owned-refresh-never-returned-to-consumer",
              scopes: input.grant ?? ["ads_read", "ads_management"],
              expiresAt: input.expiry ?? null,
            }),
        ),
      );
      return { ...record, binding };
    }
    async function service(
      tx: AppTx,
      purpose: JobPurpose = "performance.jobs.run",
      initiator = owner.actor.userId,
    ) {
      return requireServiceWorkspaceInTransaction(
        tx,
        serviceCapabilityForCli(purpose),
        { workspaceId: owner.workspaceId, initiatorUserId: initiator },
        "owner",
      );
    }
    const references = (keyring = keys) =>
      createAdvertisingCredentialReference({ keyring });
    async function read(
      ref: string,
      purpose: JobPurpose = "performance.jobs.run",
      initiator = owner.actor.userId,
    ) {
      return h.db.transaction(async (tx) =>
        references().readForService({
          tx,
          context: await service(tx, purpose, initiator),
          credentialRef: ref,
        }),
      );
    }

    it("uses the caller transaction and original context, exposes only load, and rolls read audit back with the caller", async () => {
      const stored = await store();
      const [before] =
        await h.client`SELECT count(*)::int AS count FROM identity_audit_events WHERE target_id=${stored.credentialRef}`;
      await expect(
        h.db.transaction(async (tx) => {
          const context = await service(tx);
          const [xid] = await tx.execute(
            sql`SELECT txid_current()::text AS id`,
          );
          await createCredentialVault(keys).withReadOnlyServiceTransaction(
            tx,
            context,
            async (scope) => {
              expect(scope.tx).toBe(tx);
              expect(scope.context).toBe(context);
              expect(Object.keys(scope.vault)).toEqual(["load"]);
              expect(
                (await scope.vault.load(stored.binding, stored.credentialRef))
                  ?.payload.accessToken,
              ).toBe("owned-native-token-not-a-provider-credential");
            },
          );
          const [after] = await tx.execute(
            sql`SELECT txid_current()::text AS id`,
          );
          expect(after.id).toBe(xid.id);
          throw new Error("controlled_read_rollback");
        }),
      ).rejects.toThrow("controlled_read_rollback");
      const [after] =
        await h.client`SELECT count(*)::int AS count FROM identity_audit_events WHERE target_id=${stored.credentialRef}`;
      expect(after.count).toBe(before.count);
    });

    it("loads the persisted private Meta subject for the successor owner, while the removed original owner cannot read", async () => {
      const stored = await store({
        subject: `private-origin-${owner.actor.userId}`,
      });
      await h.client.begin(async (tx) => {
        await tx`UPDATE identity_workspaces SET owner_user_id=${successor.actor.userId} WHERE id=${owner.workspaceId}`;
        await tx`DELETE FROM identity_memberships WHERE workspace_id=${owner.workspaceId} AND user_id=${owner.actor.userId}`;
      });
      await expect(read(stored.credentialRef)).rejects.toMatchObject({
        code: "NOT_FOUND",
      });
      const value = await read(
        stored.credentialRef,
        "performance.jobs.run",
        successor.actor.userId,
      );
      expect(value).toMatchObject({
        accessToken: "owned-native-token-not-a-provider-credential",
        revision: 1,
      });
      expect(value).not.toHaveProperty("refreshToken");
      expect(value).not.toHaveProperty("subjectRef");
      const [audit] =
        await h.client`SELECT actor_kind,actor_user_id FROM identity_audit_events WHERE target_id=${stored.credentialRef} AND metadata->>'operation'='read' ORDER BY created_at DESC LIMIT 1`;
      expect(audit).toEqual({ actor_kind: "system", actor_user_id: null });
    });

    it("checks real purpose and current owner before any secret is exposed", async () => {
      const stored = await store();
      await h.db.transaction(async (tx) => {
        const context = await service(tx);
        await expect(
          references().readForService({
            tx,
            context: {
              ...context,
              service: { purpose: "performance.jobs.run" },
            } as ServiceWorkspaceContext,
            credentialRef: stored.credentialRef,
          }),
        ).rejects.toMatchObject({ code: "FORBIDDEN" });
        const wrong = await service(tx, "creative.jobs.run");
        await expect(
          createCredentialVault(keys).withReadOnlyServiceTransaction(
            tx,
            wrong,
            async () => null,
          ),
        ).rejects.toMatchObject({ code: "FORBIDDEN" });
        vi.stubEnv("INTERNAL_JOB_SCOPES", "advertising.jobs.run");
        await expect(
          references().readForService({
            tx,
            context,
            credentialRef: stored.credentialRef,
          }),
        ).rejects.toMatchObject({ code: "FORBIDDEN" });
      });
      vi.stubEnv("INTERNAL_JOB_SCOPES", scopes);
      await expect(
        read(
          stored.credentialRef,
          "performance.jobs.run",
          successor.actor.userId,
        ),
      ).rejects.toMatchObject({ code: "FORBIDDEN" });
    });

    it("enforces the service-to-vault purpose boundary and real returned Meta grants", async () => {
      const readOnly = await store({ grant: ["ads_read"] });
      expect(await read(readOnly.credentialRef)).not.toBeNull();
      expect(
        await read(readOnly.credentialRef, "advertising.jobs.run"),
      ).toBeNull();
      const publication = await store({
        purpose: "publishing",
        grant: ["https://www.googleapis.com/auth/youtube.readonly"],
      });
      await expect(
        h.db.transaction(async (tx) =>
          createCredentialVault(keys).withReadOnlyServiceTransaction(
            tx,
            await service(tx, "advertising.jobs.run"),
            ({ vault }) =>
              vault.load(publication.binding, publication.credentialRef),
          ),
        ),
      ).rejects.toMatchObject({ code: "CREDENTIAL_INVALID" });
    });

    it("rejects foreign references and expired/revoked credentials, including key loss", async () => {
      const other = await store({ tenant: foreign });
      expect(await read(other.credentialRef)).toBeNull();
      const expired = await store({
        expiry: new Date(Date.now() - 1000).toISOString(),
      });
      expect(await read(expired.credentialRef)).toBeNull();
      const stored = await store();
      await h.db.transaction(async (tx) => {
        await expect(
          references({ getKey: async () => null }).readForService({
            tx,
            context: await service(tx),
            credentialRef: stored.credentialRef,
          }),
        ).rejects.toBeDefined();
      });
      await h.db.transaction((tx) =>
        references().revoke({
          tx,
          actor: owner.owner.actor,
          workspaceId: owner.workspaceId,
          credentialRef: stored.credentialRef,
        }),
      );
      expect(await read(stored.credentialRef)).toBeNull();
    });

    it("keeps user setup reads owner-only and checks the requested grant", async () => {
      const stored = await store({ grant: ["ads_read"] });
      const request = {
        workspaceId: owner.workspaceId,
        credentialRef: stored.credentialRef,
        requiredScope: "ads_read" as const,
      };
      const value = await h.db.transaction((tx) =>
        references().readForOwner({ ...request, tx, actor: owner.owner.actor }),
      );
      expect(value?.scopes).toEqual(["ads_read"]);
      expect(
        await h.db.transaction((tx) =>
          references().readForOwner({
            ...request,
            requiredScope: "ads_management",
            tx,
            actor: owner.owner.actor,
          }),
        ),
      ).toBeNull();
      await expect(
        h.db.transaction((tx) =>
          references().readForOwner({
            ...request,
            tx,
            actor: successor.owner.actor,
          }),
        ),
      ).rejects.toMatchObject({ code: "FORBIDDEN" });
    });

    it("closes escaped read capability after its callback and drains an unawaited read before returning", async () => {
      const stored = await store();
      let release!: (key: Uint8Array) => void;
      let entered!: () => void;
      const started = new Promise<void>((resolve) => {
        entered = resolve;
      });
      const key = new Promise<Uint8Array>((resolve) => {
        release = resolve;
      });
      let escaped!: ReadOnlyServiceCredentialContext["vault"];
      let completed = false;
      const waitingKeys: KeyringPort = {
        getKey: async () => {
          entered();
          return key;
        },
      };
      const transaction = h.db
        .transaction(async (tx) =>
          createCredentialVault(waitingKeys).withReadOnlyServiceTransaction(
            tx,
            await service(tx),
            async (scope) => {
              escaped = scope.vault;
              void scope.vault.load(stored.binding, stored.credentialRef);
              return "finished";
            },
          ),
        )
        .then((value) => {
          completed = true;
          return value;
        });
      await started;
      await new Promise((resolve) => setTimeout(resolve, 10));
      expect(completed).toBe(false);
      release(new Uint8Array(32).fill(91));
      expect(await transaction).toBe("finished");
      await expect(
        escaped.load(stored.binding, stored.credentialRef),
      ).rejects.toMatchObject({ code: "CREDENTIAL_INVALID" });
    });
  },
);
