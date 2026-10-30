import "server-only";
import type { Actor } from "@/lib/auth/actor";
import type { AppTx } from "@/lib/db";
import type { ServiceCapability } from "@/lib/jobs/service";
import type { KeyringPort } from "@/modules/publishing/application/ports";
import { createAdvertisingCredentialReference } from "@/modules/publishing/infrastructure/advertising-credential-reference";
import {
  type CredentialBinding,
  createCredentialVault,
} from "@/modules/publishing/infrastructure/credential-vault";
import type { CredentialPayload } from "@/modules/publishing/infrastructure/secrets";
import { publishingKeyringFromEnvironment } from "@/modules/publishing/infrastructure/secrets";

export function metaCredentialBinding(actorId: string): CredentialBinding {
  return {
    provider: "meta",
    purpose: "advertising",
    subjectRef: `meta-user-${actorId}`,
  };
}

/** Advertising callback writes use the caller's transaction for vault and connection atomicity. */
export function createMetaOAuthCredentialTransactionPort(input: {
  keyring: KeyringPort | null;
}) {
  const storageAvailable = input.keyring !== null;
  const keyring = input.keyring ?? {
    async getKey() {
      return null;
    },
  };
  const vault = createCredentialVault(keyring);
  const references = createAdvertisingCredentialReference({
    keyring,
  });
  return {
    async store(
      tx: AppTx,
      actor: Actor,
      workspaceId: string,
      token: string,
      expiresAt?: Date,
    ): Promise<string> {
      if (!storageAvailable)
        throw new Error("Meta credential storage is unavailable.");
      const payload: CredentialPayload = {
        accessToken: token,
        refreshToken: null,
        scopes: ["ads_read", "ads_management"],
        expiresAt: expiresAt?.toISOString() ?? null,
      };
      const stored = await vault.withAuthorizedTransaction(
        tx,
        actor,
        workspaceId,
        "owner",
        ({ vault: scoped }) =>
          scoped.store(metaCredentialBinding(actor.userId), payload),
      );
      return stored.credentialRef;
    },
    revoke(
      tx: AppTx,
      actor: Actor,
      workspaceId: string,
      credentialRef: string,
    ) {
      return references.revoke({ tx, actor, workspaceId, credentialRef });
    },
    status(
      tx: AppTx,
      actor: Actor,
      workspaceId: string,
      credentialRef: string,
    ) {
      if (!storageAvailable)
        return Promise.resolve({ status: "missing", expiresAt: null });
      return references.status({ tx, actor, workspaceId, credentialRef });
    },
  } as const;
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
