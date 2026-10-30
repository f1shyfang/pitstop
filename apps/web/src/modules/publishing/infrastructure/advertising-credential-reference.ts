import "server-only";

import { and, eq } from "drizzle-orm";
import type { Actor } from "@/lib/auth/actor";
import type { AppTx } from "@/lib/db";
import type { KeyringPort } from "../application/ports";
import { createCredentialVault } from "./credential-vault";
import { publishingCredentialVault } from "./schema";
import { CredentialVaultError } from "./secrets";

const PROVIDER = "meta";
const PURPOSE = "advertising" as const;
const CREDENTIAL_REF_PATTERN =
  /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

function assertCredentialRef(credentialRef: string): void {
  if (!CREDENTIAL_REF_PATTERN.test(credentialRef))
    throw new CredentialVaultError(
      "CREDENTIAL_INVALID",
      "Credential reference is invalid.",
    );
}

export type AdvertisingCredentialReferenceStatus = Readonly<{
  status: "available" | "expired" | "revoked" | "missing";
  expiresAt: string | null;
}>;

export type AdvertisingCredentialReference = Readonly<{
  revoke(input: {
    tx: AppTx;
    actor: Actor;
    workspaceId: string;
    credentialRef: string;
  }): Promise<{ revoked: boolean }>;
  status(input: {
    tx: AppTx;
    actor: Actor;
    workspaceId: string;
    credentialRef: string;
  }): Promise<AdvertisingCredentialReferenceStatus>;
}>;

/**
 * Narrow owner/member facade for legacy Meta Advertising credential references.
 * The persisted vault subject binding stays private to Publishing and is only
 * used after the exact reference is found within the authorized workspace.
 */
export function createAdvertisingCredentialReference(input: {
  keyring: KeyringPort;
  now?: () => Date;
}): AdvertisingCredentialReference {
  const vault = createCredentialVault(input.keyring, { now: input.now });
  const now = input.now ?? (() => new Date());

  return {
    async revoke({ tx, actor, workspaceId, credentialRef }) {
      assertCredentialRef(credentialRef);
      return vault.withAuthorizedTransaction(
        tx,
        actor,
        workspaceId,
        "owner",
        async ({ vault: scopedVault, tx: authorizedTx, context }) => {
          const [row] = await authorizedTx
            .select({
              subjectRef: publishingCredentialVault.subjectRef,
              revokedAt: publishingCredentialVault.revokedAt,
            })
            .from(publishingCredentialVault)
            .where(
              and(
                eq(publishingCredentialVault.id, credentialRef),
                eq(publishingCredentialVault.workspaceId, context.workspaceId),
                eq(publishingCredentialVault.provider, PROVIDER),
                eq(publishingCredentialVault.purpose, PURPOSE),
              ),
            )
            .limit(1);

          if (!row || row.revokedAt) return { revoked: false };
          await scopedVault.revoke(
            {
              provider: PROVIDER,
              purpose: PURPOSE,
              subjectRef: row.subjectRef,
            },
            credentialRef,
          );
          return { revoked: true };
        },
      );
    },

    async status({ tx, actor, workspaceId, credentialRef }) {
      assertCredentialRef(credentialRef);
      return vault.withAuthorizedTransaction(
        tx,
        actor,
        workspaceId,
        "member",
        async ({ vault: scopedVault, tx: authorizedTx, context }) => {
          const [row] = await authorizedTx
            .select({
              subjectRef: publishingCredentialVault.subjectRef,
              expiresAt: publishingCredentialVault.expiresAt,
              revokedAt: publishingCredentialVault.revokedAt,
            })
            .from(publishingCredentialVault)
            .where(
              and(
                eq(publishingCredentialVault.id, credentialRef),
                eq(publishingCredentialVault.workspaceId, context.workspaceId),
                eq(publishingCredentialVault.provider, PROVIDER),
                eq(publishingCredentialVault.purpose, PURPOSE),
              ),
            )
            .limit(1);

          if (!row) return { status: "missing", expiresAt: null };
          const expiresAt = row.expiresAt?.toISOString() ?? null;
          if (row.revokedAt) return { status: "revoked", expiresAt };
          if (row.expiresAt && row.expiresAt.getTime() <= now().getTime())
            return { status: "expired", expiresAt };

          // A usable status requires the existing vault to authenticate the
          // ciphertext with its real keyring. Discard the decrypted payload.
          const loaded = await scopedVault.load(
            {
              provider: PROVIDER,
              purpose: PURPOSE,
              subjectRef: row.subjectRef,
            },
            credentialRef,
          );
          if (!loaded) return { status: "missing", expiresAt: null };
          return { status: "available", expiresAt };
        },
      );
    },
  };
}
