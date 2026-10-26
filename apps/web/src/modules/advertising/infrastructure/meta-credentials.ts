import "server-only";
import type { Actor } from "@/lib/auth/actor";
import { assertServiceCapability, type ServiceCapability } from "@/lib/jobs/service";
import type { AppTx } from "@/lib/db";
import {
  createCredentialVault,
  type CredentialBinding,
} from "@/modules/publishing/infrastructure/credential-vault";
import { createDurableCredentialVault, type CredentialPayload } from "@/modules/publishing/infrastructure/secrets";
import type { KeyringPort } from "@/modules/publishing/application/ports";
import { publishingKeyringFromEnvironment } from "@/modules/publishing/infrastructure/secrets";
import type { ProviderSecretStore } from "./meta-oauth";

export function metaCredentialBinding(actorId: string): CredentialBinding {
  return {
    provider: "meta",
    purpose: "advertising",
    subjectRef: `meta-user-${actorId}`,
  };
}

/** User OAuth callbacks store and revoke under the actor's live locked membership. */
export function createMetaOAuthCredentialStore(input: {
  actor: Actor;
  workspaceId: string;
  keyring: KeyringPort;
}): ProviderSecretStore {
  const scoped = createCredentialVault(input.keyring);
  const binding = metaCredentialBinding(input.actor.userId);
  return {
    async storeMetaUserToken(request) {
      if (request.workspaceId !== input.workspaceId || request.actorId !== input.actor.userId)
        throw new Error("Meta credential authority changed.");
      const payload: CredentialPayload = {
        accessToken: request.token,
        refreshToken: null,
        scopes: ["ads_read", "ads_management"],
        expiresAt: request.expiresAt?.toISOString() ?? null,
      };
      const stored = await scoped.withWorkspace(
        input.actor,
        input.workspaceId,
        "owner",
        ({ vault }) => vault.store(binding, payload),
      );
      return stored.credentialRef;
    },
    async deleteSecret(reference) {
      await scoped.withWorkspace(input.actor, input.workspaceId, "owner", ({ vault }) =>
        vault.revoke(binding, reference),
      );
    },
  };
}

/**
 * Worker reads use Identity's genuine service capability and current initiating
 * owner membership. The callback completes before the provider HTTP request.
 */
export function createMetaWorkerCredentialResolver(input: {
  capability: ServiceCapability;
  keyring: KeyringPort;
  now?: () => Date;
}) {
  const scoped = createCredentialVault(input.keyring);
  const durable = createDurableCredentialVault(input.keyring, { now: input.now });
  const now = input.now ?? (() => new Date());
  const validAccessToken = (payload: CredentialPayload | undefined): string | null => {
    if (!payload || !payload.scopes.includes("ads_read") || !payload.scopes.includes("ads_management") ||
      (payload.expiresAt !== null && Date.parse(payload.expiresAt) <= now().getTime())) return null;
    return payload.accessToken;
  };
  return {
    async getCredential(request: {
      workspaceId: string;
      actorId: string;
      accountId: string;
      secretRef: string;
    }): Promise<string | null> {
      try {
        const loaded = await scoped.withService(
          input.capability,
          { workspaceId: request.workspaceId, initiatorUserId: request.actorId },
          "owner",
          ({ vault }) => vault.load(metaCredentialBinding(request.actorId), request.secretRef),
        );
        if (!loaded) return null;
        return validAccessToken(loaded.payload);
      } catch {
        return null;
      }
    },
    /**
     * Terminal lookups use the caller's locked AppTx and the persisted connection
     * credential owner. The caller must have already asserted the advertising
     * runner capability and verified the immutable operation plus live fence.
     */
    async getCredentialInTransaction(tx: AppTx, request: {
      workspaceId: string;
      credentialActorId: string;
      accountId: string;
      secretRef: string;
    }): Promise<string | null> {
      try {
        assertServiceCapability(input.capability, "advertising.jobs.run");
        const loaded = await durable.load(tx, {
          workspaceId: request.workspaceId,
          ...metaCredentialBinding(request.credentialActorId),
        }, request.secretRef, { actorUserId: null, actorKind: "system" });
        return validAccessToken(loaded?.payload);
      } catch {
        return null;
      }
    },
  };
}

export function createConfiguredMetaCredentialKeyring(): KeyringPort | null {
  return publishingKeyringFromEnvironment();
}
