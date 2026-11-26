import { randomUUID } from "node:crypto";
import { afterAll, beforeAll, describe, expect, it, vi } from "vitest";
import type { AppTx } from "@/lib/db";
import {
  requireServiceWorkspaceInTransaction,
  type ServiceWorkspaceContext,
  serviceCapabilityForCli,
} from "@/lib/jobs/service";
import {
  openResearchFixture,
  type ResearchFixture,
} from "@/modules/intelligence/infrastructure/pilot-research-protocol.test-fixture";
import {
  inspectCredentialMetadataForOwner,
  inspectCredentialMetadataForService,
} from "./credential-metadata-reference";
import { createCredentialVault } from "./credential-vault";

const url = process.env.PUBLISHING_CREDENTIAL_TEST_DATABASE_URL;
if (process.env.PUBLISHING_CREDENTIAL_NATIVE_REQUIRED === "true" && !url)
  throw new Error("PUBLISHING_CREDENTIAL_TEST_DATABASE_URL_required");

describe.skipIf(!url)("nonsecret credential binding metadata", () => {
  let h: ResearchFixture;
  beforeAll(async () => {
    if (!url) throw new Error("owned credential database required");
    h = await openResearchFixture(url);
    vi.stubEnv(
      "INTERNAL_JOB_TOKEN",
      "owned-metadata-token-000000000000000000000",
    );
    vi.stubEnv(
      "INTERNAL_JOB_SCOPES",
      "performance.jobs.run,advertising.jobs.run,publishing.jobs.run,creative.jobs.run",
    );
  }, 120_000);
  afterAll(async () => {
    vi.unstubAllEnvs();
    if (h) await h.close();
  });
  async function setup() {
    const owner = await h.ownerFixture();
    const subjectRef = `private-${randomUUID()}`;
    const vault = createCredentialVault(
      { getKey: async () => new Uint8Array(32).fill(47) },
      { activeKeyId: "metadata-v1" },
    );
    const binding = {
      provider: "meta",
      purpose: "advertising",
      subjectRef,
    } as const;
    const stored = await h.db.transaction((tx) =>
      vault.withAuthorizedTransaction(
        tx,
        owner.owner.actor,
        owner.workspaceId,
        "owner",
        ({ vault }) =>
          vault.store(binding, {
            accessToken: "metadata-native-secret-never-projected",
            refreshToken: "metadata-native-refresh-never-projected",
            scopes: ["ads_read"],
            expiresAt: null,
          }),
      ),
    );
    const reference = {
      provider: "meta",
      purpose: "advertising",
      credentialRef: stored.credentialRef,
    } as const;
    const inspect = () =>
      h.db.transaction((tx) =>
        inspectCredentialMetadataForOwner({
          tx,
          actor: owner.owner.actor,
          workspaceId: owner.workspaceId,
          binding: reference,
        }),
      );
    return { owner, vault, binding, reference, inspect, subjectRef };
  }
  async function service(
    tx: AppTx,
    owner: Awaited<ReturnType<ResearchFixture["ownerFixture"]>>,
    purpose:
      | "performance.jobs.run"
      | "publishing.jobs.run"
      | "creative.jobs.run" = "performance.jobs.run",
  ) {
    return requireServiceWorkspaceInTransaction(
      tx,
      serviceCapabilityForCli(purpose),
      {
        workspaceId: owner.workspaceId,
        initiatorUserId: owner.owner.actor.userId,
      },
      "owner",
    );
  }

  it("projects only metadata with no keyring access and preserves a stable opaque fingerprint", async () => {
    const x = await setup();
    const before = await x.inspect();
    expect(before).toEqual(await x.inspect());
    expect(
      await h.db.transaction((tx) =>
        inspectCredentialMetadataForOwner({
          tx,
          actor: x.owner.owner.actor,
          workspaceId: x.owner.workspaceId.toUpperCase(),
          binding: {
            ...x.reference,
            credentialRef: x.reference.credentialRef.toUpperCase(),
          },
        }),
      ),
    ).toEqual(before);
    expect(before).toMatchObject({
      state: "current",
      revision: 1,
      expiresAt: null,
      fingerprint: expect.stringMatching(/^[0-9a-f]{64}$/),
    });
    expect(Object.keys(before ?? {}).sort()).toEqual([
      "expiresAt",
      "fingerprint",
      "revision",
      "state",
    ]);
    expect(JSON.stringify(before)).not.toContain(x.subjectRef);
    expect(JSON.stringify(before)).not.toContain("native-secret");
    const current = await h.db.transaction(async (tx) =>
      inspectCredentialMetadataForService({
        tx,
        context: await service(tx, x.owner),
        binding: x.reference,
      }),
    );
    expect(current).toEqual(before);
  });

  it("changes the fingerprint on real vault replacement and revocation without decrypting during inspection", async () => {
    const x = await setup();
    const before = await x.inspect();
    const expiresAt = new Date(Date.now() - 60_000).toISOString();
    await h.db.transaction((tx) =>
      x.vault.withAuthorizedTransaction(
        tx,
        x.owner.owner.actor,
        x.owner.workspaceId,
        "owner",
        ({ vault }) =>
          vault.replace(x.binding, x.reference.credentialRef, 1, {
            accessToken: "replacement-native-secret",
            refreshToken: null,
            scopes: ["ads_read"],
            expiresAt,
          }),
      ),
    );
    const expired = await x.inspect();
    expect(expired).toMatchObject({ state: "expired", revision: 2, expiresAt });
    expect(expired?.fingerprint).not.toBe(before?.fingerprint);
    await h.db.transaction((tx) =>
      x.vault.withAuthorizedTransaction(
        tx,
        x.owner.owner.actor,
        x.owner.workspaceId,
        "owner",
        ({ vault }) => vault.revoke(x.binding, x.reference.credentialRef),
      ),
    );
    const revoked = await x.inspect();
    expect(revoked?.state).toBe("revoked");
    expect(revoked?.fingerprint).not.toBe(expired?.fingerprint);
  });

  it("does not resolve foreign references, mismatched providers or manufactured purpose pairs", async () => {
    const x = await setup();
    const foreign = await h.ownerFixture();
    expect(
      await h.db.transaction((tx) =>
        inspectCredentialMetadataForOwner({
          tx,
          actor: foreign.owner.actor,
          workspaceId: foreign.workspaceId,
          binding: x.reference,
        }),
      ),
    ).toBeNull();
    expect(
      await h.db.transaction((tx) =>
        inspectCredentialMetadataForOwner({
          tx,
          actor: x.owner.owner.actor,
          workspaceId: x.owner.workspaceId,
          binding: {
            ...x.reference,
            provider: "youtube",
            purpose: "publishing",
          },
        }),
      ),
    ).toBeNull();
    await expect(
      h.db.transaction((tx) =>
        inspectCredentialMetadataForOwner({
          tx,
          actor: x.owner.owner.actor,
          workspaceId: x.owner.workspaceId,
          binding: { ...x.reference, provider: "youtube" },
        }),
      ),
    ).rejects.toMatchObject({ code: "VALIDATION_ERROR" });
  });

  it("requires a genuine enabled consumer purpose and enforces its vault purpose", async () => {
    const x = await setup();
    for (const purpose of [
      "creative.jobs.run",
      "publishing.jobs.run",
    ] as const) {
      await expect(
        h.db.transaction(async (tx) =>
          inspectCredentialMetadataForService({
            tx,
            context: await service(tx, x.owner, purpose),
            binding: x.reference,
          }),
        ),
      ).rejects.toMatchObject({ code: "FORBIDDEN" });
    }
    await h.db.transaction(async (tx) => {
      const context = await service(tx, x.owner);
      await expect(
        inspectCredentialMetadataForService({
          tx,
          context: {
            ...context,
            service: { purpose: "performance.jobs.run" },
          } as ServiceWorkspaceContext,
          binding: x.reference,
        }),
      ).rejects.toMatchObject({ code: "FORBIDDEN" });
      vi.stubEnv("INTERNAL_JOB_SCOPES", "publishing.jobs.run");
      await expect(
        inspectCredentialMetadataForService({
          tx,
          context,
          binding: x.reference,
        }),
      ).rejects.toMatchObject({ code: "FORBIDDEN" });
    });
    vi.stubEnv(
      "INTERNAL_JOB_SCOPES",
      "performance.jobs.run,advertising.jobs.run,publishing.jobs.run,creative.jobs.run",
    );
  });

  it("checks current membership and owner after an actual transfer", async () => {
    const x = await setup();
    const successor = await h.ownerFixture();
    await h.client`INSERT INTO identity_memberships(workspace_id,user_id) VALUES(${x.owner.workspaceId},${successor.owner.actor.userId})`;
    await h.client`UPDATE identity_workspaces SET owner_user_id=${successor.owner.actor.userId} WHERE id=${x.owner.workspaceId}`;
    await expect(x.inspect()).rejects.toMatchObject({ code: "FORBIDDEN" });
    const next = await h.db.transaction((tx) =>
      inspectCredentialMetadataForOwner({
        tx,
        actor: successor.owner.actor,
        workspaceId: x.owner.workspaceId,
        binding: x.reference,
      }),
    );
    expect(next?.state).toBe("current");
    await h.client`DELETE FROM identity_memberships WHERE workspace_id=${x.owner.workspaceId} AND user_id=${x.owner.owner.actor.userId}`;
    await expect(x.inspect()).rejects.toMatchObject({ code: "NOT_FOUND" });
  });
});
