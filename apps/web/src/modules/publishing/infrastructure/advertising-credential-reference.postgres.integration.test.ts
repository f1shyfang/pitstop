import { randomUUID } from "node:crypto";
import { sql } from "drizzle-orm";
import { afterAll, beforeAll, beforeEach, describe, expect, it } from "vitest";
import type { Actor } from "@/lib/auth/actor";
import type { AppTx } from "@/lib/db";
import {
  openResearchFixture,
  type ResearchFixture,
} from "@/modules/intelligence/infrastructure/pilot-research-protocol.test-fixture";
import type { KeyringPort } from "../application/ports";
import { createAdvertisingCredentialReference } from "./advertising-credential-reference";
import { createCredentialVault } from "./credential-vault";

const url = process.env.PUBLISHING_CREDENTIAL_TEST_DATABASE_URL;
const keyring: KeyringPort = {
  getKey: async (id) =>
    id === "owned-native-key" ? new Uint8Array(32).fill(73) : null,
};
const clock = new Date("2026-11-15T09:00:00Z");

describe.skipIf(!url)(
  "Advertising credential reference on canonical native PostgreSQL",
  () => {
    let h: ResearchFixture;
    let owner: Awaited<ReturnType<ResearchFixture["ownerFixture"]>>;
    let member: typeof owner;
    let outsider: typeof owner;
    let successor: typeof owner;
    beforeAll(async () => {
      if (!url)
        throw new Error("explicit allocated credential database required");
      h = await openResearchFixture(url);
    }, 120_000);
    beforeEach(async () => {
      owner = await h.ownerFixture();
      member = await h.ownerFixture();
      outsider = await h.ownerFixture();
      successor = await h.ownerFixture();
      await h.client`INSERT INTO identity_memberships(workspace_id,user_id) VALUES
      (${owner.workspaceId},${member.actor.userId}),(${owner.workspaceId},${successor.actor.userId})`;
    });
    afterAll(async () => {
      if (h) await h.close();
    });

    const facade = (keys = keyring) =>
      createAdvertisingCredentialReference({ keyring: keys, now: () => clock });
    const transaction = <T>(run: (tx: AppTx) => Promise<T>) =>
      h.db.transaction(run);
    async function store(
      input: {
        provider?: string;
        purpose?: "publishing" | "advertising";
        tenant?: typeof owner;
        expiresAt?: string;
      } = {},
    ) {
      const tenant = input.tenant ?? owner;
      const vault = createCredentialVault(keyring, {
        activeKeyId: "owned-native-key",
        now: () => clock,
      });
      return transaction((tx) =>
        vault.withAuthorizedTransaction(
          tx,
          tenant.owner.actor,
          tenant.workspaceId,
          "owner",
          ({ vault: scope }) =>
            scope.store(
              {
                provider: input.provider ?? "meta",
                purpose: input.purpose ?? "advertising",
                subjectRef: `native-${randomUUID()}`,
              },
              {
                accessToken: "owned-native-token-never-return",
                refreshToken: null,
                scopes: ["ads_read"],
                expiresAt: input.expiresAt ?? null,
              },
            ),
        ),
      );
    }
    const status = (
      credentialRef: string,
      actor: Actor = member.owner.actor,
      keys = keyring,
    ) =>
      transaction((tx) =>
        facade(keys).status({
          tx,
          actor,
          workspaceId: owner.workspaceId,
          credentialRef,
        }),
      );
    const revoke = (
      credentialRef: string,
      actor: Actor = owner.owner.actor,
      keys = keyring,
    ) =>
      transaction((tx) =>
        facade(keys).revoke({
          tx,
          actor,
          workspaceId: owner.workspaceId,
          credentialRef,
        }),
      );

    it("uses the current owner after transfer and rejects the removed original owner", async () => {
      const stored = await store();
      await h.client.begin(async (tx) => {
        await tx`UPDATE identity_workspaces SET owner_user_id=${successor.actor.userId} WHERE id=${owner.workspaceId}`;
      });
      await expect(revoke(stored.credentialRef)).rejects.toMatchObject({
        code: "FORBIDDEN",
      });
      await h.client.begin(async (tx) => {
        await tx`DELETE FROM identity_memberships WHERE workspace_id=${owner.workspaceId} AND user_id=${owner.actor.userId}`;
      });
      await expect(revoke(stored.credentialRef)).rejects.toMatchObject({
        code: "NOT_FOUND",
      });
      await expect(
        revoke(stored.credentialRef, successor.owner.actor),
      ).resolves.toEqual({ revoked: true });
      await expect(status(stored.credentialRef)).resolves.toEqual({
        status: "revoked",
        expiresAt: null,
      });
      const [audit] =
        await h.client`SELECT actor_user_id FROM identity_audit_events WHERE target_id=${stored.credentialRef} AND metadata->>'operation'='revoke'`;
      expect(audit.actor_user_id).toBe(successor.actor.userId);
    });

    it("isolates members, outsiders, workspaces, providers and purposes without exposing secrets", async () => {
      const stored = await store();
      await expect(
        revoke(stored.credentialRef, member.owner.actor),
      ).rejects.toMatchObject({ code: "FORBIDDEN" });
      await expect(
        status(stored.credentialRef, outsider.owner.actor),
      ).rejects.toMatchObject({ code: "NOT_FOUND" });
      const observed = await status(stored.credentialRef);
      expect(observed).toEqual({ status: "available", expiresAt: null });
      expect(Object.keys(observed).sort()).toEqual(["expiresAt", "status"]);
      expect(JSON.stringify(observed)).not.toContain("owned-native-token");
      for (const inaccessible of [
        await store({ provider: "youtube" }),
        await store({ purpose: "publishing" }),
        await store({ tenant: outsider }),
      ]) {
        await expect(status(inaccessible.credentialRef)).resolves.toEqual({
          status: "missing",
          expiresAt: null,
        });
        await expect(revoke(inaccessible.credentialRef)).resolves.toEqual({
          revoked: false,
        });
      }
    });

    it("reports expiry and fails closed for missing keys, throwing keyrings and ciphertext tampering", async () => {
      const expired = await store({ expiresAt: "2026-11-14T00:00:00Z" });
      await expect(status(expired.credentialRef)).resolves.toEqual({
        status: "expired",
        expiresAt: "2026-11-14T00:00:00.000Z",
      });
      await expect(status(randomUUID())).resolves.toEqual({
        status: "missing",
        expiresAt: null,
      });
      const stored = await store();
      await expect(
        status(stored.credentialRef, member.owner.actor, {
          getKey: async () => null,
        }),
      ).rejects.toMatchObject({ code: "CREDENTIAL_KEY_UNAVAILABLE" });
      const throwing = {
        getKey: async () => {
          throw new Error("sensitive-keyring-detail");
        },
      };
      const failure = await status(
        stored.credentialRef,
        member.owner.actor,
        throwing,
      ).catch((error: unknown) => error);
      expect(failure).toMatchObject({ code: "CREDENTIAL_KEY_UNAVAILABLE" });
      expect(String(failure)).not.toContain("sensitive-keyring-detail");
      await h.client`UPDATE publishing_credential_vault SET sealed_payload=set_byte(sealed_payload,28,get_byte(sealed_payload,28)#1) WHERE id=${stored.credentialRef}`;
      await expect(status(stored.credentialRef)).rejects.toMatchObject({
        code: "CREDENTIAL_INVALID",
      });
    });

    it("revokes without keys, is idempotent and rolls back credentials and audit with the caller's AppTx", async () => {
      const stored = await store();
      let lookups = 0;
      const unavailable = {
        getKey: async () => {
          lookups++;
          throw new Error("no decryption permitted");
        },
      };
      await expect(
        revoke(stored.credentialRef, owner.owner.actor, unavailable),
      ).resolves.toEqual({ revoked: true });
      await expect(
        revoke(stored.credentialRef, owner.owner.actor, unavailable),
      ).resolves.toEqual({ revoked: false });
      expect(lookups).toBe(0);
      const rollback = await store();
      await expect(
        transaction(async (tx) => {
          await facade().revoke({
            tx,
            actor: owner.owner.actor,
            workspaceId: owner.workspaceId,
            credentialRef: rollback.credentialRef,
          });
          await tx.execute(
            sql`UPDATE identity_workspaces SET name='must roll back' WHERE id=${owner.workspaceId}::uuid`,
          );
          throw new Error("owned transaction rollback");
        }),
      ).rejects.toThrow("owned transaction rollback");
      const [row] =
        await h.client`SELECT revoked_at FROM publishing_credential_vault WHERE id=${rollback.credentialRef}`;
      expect(row.revoked_at).toBeNull();
      const [audit] =
        await h.client`SELECT count(*)::int AS count FROM identity_audit_events WHERE target_id=${rollback.credentialRef} AND metadata->>'operation'='revoke'`;
      expect(audit.count).toBe(0);
      const [workspace] =
        await h.client`SELECT name FROM identity_workspaces WHERE id=${owner.workspaceId}`;
      expect(workspace.name).not.toBe("must roll back");
    });
  },
);
