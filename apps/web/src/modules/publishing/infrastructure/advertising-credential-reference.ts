import "server-only";

import { and, eq } from "drizzle-orm";
import { IdentityError } from "@/lib/api/errors";
import type { Actor } from "@/lib/auth/actor";
import type { AppTx } from "@/lib/db";
import type { ServiceWorkspaceContext } from "@/lib/jobs/service";
import type { KeyringPort } from "../application/ports";
import {
  createCredentialVault,
  type ScopedCredentialVault,
} from "./credential-vault";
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
export type AdvertisingConsumerCredential = Readonly<{
  accessToken: string;
  scopes: readonly string[];
  expiresAt: string | null;
  revision: number;
  keyId: string;
}>;

export type AdvertisingCredentialReference = Readonly<{
  readForOwner(input: {
    tx: AppTx;
    actor: Actor;
    workspaceId: string;
    credentialRef: string;
    requiredScope: "ads_read" | "ads_management";
  }): Promise<AdvertisingConsumerCredential | null>;
  readForService(input: {
    tx: AppTx;
    context: ServiceWorkspaceContext;
    credentialRef: string;
  }): Promise<AdvertisingConsumerCredential | null>;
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

  async function read(
    tx: AppTx,
    scopedVault: Pick<ScopedCredentialVault, "load">,
    workspaceId: string,
    credentialRef: string,
    requiredScope: "ads_read" | "ads_management",
  ): Promise<AdvertisingConsumerCredential | null> {
    const [row] = await tx
      .select({ subjectRef: publishingCredentialVault.subjectRef })
      .from(publishingCredentialVault)
      .where(
        and(
          eq(publishingCredentialVault.id, credentialRef),
          eq(publishingCredentialVault.workspaceId, workspaceId),
          eq(publishingCredentialVault.provider, PROVIDER),
          eq(publishingCredentialVault.purpose, PURPOSE),
        ),
      )
      .limit(1)
      .for("share");
    if (!row) return null;
    const loaded = await scopedVault.load(
      { provider: PROVIDER, purpose: PURPOSE, subjectRef: row.subjectRef },
      credentialRef,
    );
    if (
      !loaded ||
      !loaded.payload.scopes.includes(requiredScope) ||
      !/^[\x21-\x7e]{1,8192}$/.test(loaded.payload.accessToken) ||
      (loaded.payload.expiresAt !== null &&
        (!Number.isFinite(Date.parse(loaded.payload.expiresAt)) ||
          Date.parse(loaded.payload.expiresAt) <= now().getTime()))
    )
      return null;
    return {
      accessToken: loaded.payload.accessToken,
      scopes: Object.freeze([...loaded.payload.scopes]),
      expiresAt: loaded.payload.expiresAt,
      revision: loaded.revision,
      keyId: loaded.keyId,
    };
  }

  return {
    async readForOwner({
      tx,
      actor,
      workspaceId,
      credentialRef,
      requiredScope,
    }) {
      assertCredentialRef(credentialRef);
      if (requiredScope !== "ads_read" && requiredScope !== "ads_management")
        throw new IdentityError(
          "FORBIDDEN",
          "Credential scope is not allowed.",
        );
      return vault.withAuthorizedTransaction(
        tx,
        actor,
        workspaceId,
        "owner",
        (scope) =>
          read(
            scope.tx,
            scope.vault,
            scope.context.workspaceId,
            credentialRef,
            requiredScope,
          ),
      );
    },
    async readForService({ tx, context, credentialRef }) {
      assertCredentialRef(credentialRef);
      const purpose = context?.service?.purpose;
      if (
        purpose !== "performance.jobs.run" &&
        purpose !== "advertising.jobs.run"
      )
        throw new IdentityError(
          "FORBIDDEN",
          "Advertising credential service is not allowed.",
        );
      return vault.withReadOnlyServiceTransaction(tx, context, (scope) =>
        read(
          scope.tx,
          scope.vault,
          scope.context.workspaceId,
          credentialRef,
          purpose === "performance.jobs.run" ? "ads_read" : "ads_management",
        ),
      );
    },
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
