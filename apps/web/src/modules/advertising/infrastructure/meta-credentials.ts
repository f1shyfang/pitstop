import "server-only";
import type { Actor } from "@/lib/auth/actor";
import type { ServiceCapability } from "@/lib/jobs/service";
import type { KeyringPort } from "@/modules/publishing/application/ports";
import {
  type CredentialBinding,
  createCredentialVault,
} from "@/modules/publishing/infrastructure/credential-vault";
import type { CredentialPayload } from "@/modules/publishing/infrastructure/secrets";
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
      if (
        request.workspaceId !== input.workspaceId ||
        request.actorId !== input.actor.userId
      )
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
      await scoped.withWorkspace(
        input.actor,
        input.workspaceId,
        "owner",
        ({ vault }) => vault.revoke(binding, reference),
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
  const now = input.now ?? (() => new Date());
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
          {
            workspaceId: request.workspaceId,
            initiatorUserId: request.actorId,
          },
          "owner",
          ({ vault }) =>
            vault.load(
              metaCredentialBinding(request.actorId),
              request.secretRef,
            ),
        );
        if (!loaded) return null;
        const payload = loaded.payload;
        if (
          !payload.scopes.includes("ads_read") ||
          !payload.scopes.includes("ads_management") ||
          (payload.expiresAt !== null &&
            Date.parse(payload.expiresAt) <= now().getTime())
        )
          return null;
        return payload.accessToken;
      } catch {
        return null;
      }
    },
  };
}

export function createConfiguredMetaCredentialKeyring(): KeyringPort | null {
  return publishingKeyringFromEnvironment();
}
