import "server-only";
import { createCipheriv, createDecipheriv, randomBytes } from "node:crypto";
import { and, eq, isNull, sql } from "drizzle-orm";
import type { AppTx } from "@/lib/db";
import type { UserId, WorkspaceId } from "@/modules/identity/domain/ids";
import type { KeyringPort } from "../application/ports";
import {
  appendPublishingAudit,
  ensurePublishingAuditActionsRegistered,
} from "./audit";
import { publishingCredentialVault } from "./schema";

export type SealedValue = Readonly<{
  keyId: string;
  payloadVersion: 1;
  nonce: Uint8Array;
  ciphertext: Uint8Array;
  authTag: Uint8Array;
}>;

export type CredentialPayload = Readonly<{
  accessToken: string;
  refreshToken: string | null;
  scopes: readonly string[];
  expiresAt: string | null;
}>;

export function publishingKeyringFromEnvironment(): KeyringPort | null {
  const activeId = process.env.PUBLISHING_KEYRING_ACTIVE_ID;
  const source = process.env.PUBLISHING_KEYRING_KEYS;
  if (!activeId || !source) return null;
  try {
    const parsed: unknown = JSON.parse(source);
    if (!parsed || typeof parsed !== "object" || Array.isArray(parsed))
      return null;
    const entries = Object.entries(parsed);
    if (!entries.length || entries.length > 8) return null;
    const keys = new Map<string, Uint8Array>();
    for (const [id, value] of entries) {
      if (!/^[A-Za-z0-9._-]{1,64}$/.test(id) || typeof value !== "string")
        return null;
      const bytes = Buffer.from(value, "base64");
      if (bytes.byteLength !== 32 || bytes.toString("base64") !== value)
        return null;
      keys.set(id, bytes);
    }
    if (!keys.has(activeId)) return null;
    return { getKey: async (keyId) => keys.get(keyId) ?? null };
  } catch {
    return null;
  }
}

function associatedData(binding: {
  workspaceId: string;
  provider: string;
  keyId: string;
  purpose?: string;
  subjectRef?: string;
  accountId?: string;
}): Buffer {
  return Buffer.from(
    JSON.stringify({
      v: 1,
      workspaceId: binding.workspaceId,
      provider: binding.provider,
      purpose: binding.purpose ?? "publishing",
      subjectRef: binding.subjectRef ?? binding.accountId ?? "",
      keyId: binding.keyId,
    }),
    "utf8",
  );
}

async function keyBytes(keyring: KeyringPort, keyId: string): Promise<Buffer> {
  let key: Uint8Array | null;
  try {
    key = await keyring.getKey(keyId);
  } catch {
    throw new Error("Publishing encryption key is unavailable.");
  }
  if (!key || key.byteLength !== 32)
    throw new Error("Publishing encryption key is unavailable.");
  return Buffer.from(key);
}

export function createCredentialVault(keyring: KeyringPort) {
  function validatePayload(payload: CredentialPayload): void {
    if (
      !payload ||
      typeof payload.accessToken !== "string" ||
      !payload.accessToken ||
      payload.accessToken.length > 16_384 ||
      (payload.refreshToken !== null &&
        (typeof payload.refreshToken !== "string" ||
          payload.refreshToken.length > 16_384)) ||
      !Array.isArray(payload.scopes) ||
      payload.scopes.length > 64 ||
      payload.scopes.some(
        (scope) =>
          typeof scope !== "string" ||
          scope.length < 1 ||
          scope.length > 256 ||
          /[\u0000-\u001f\u007f]/.test(scope),
      ) ||
      new Set(payload.scopes).size !== payload.scopes.length ||
      (payload.expiresAt !== null &&
        (typeof payload.expiresAt !== "string" ||
          !Number.isFinite(Date.parse(payload.expiresAt)) ||
          new Date(payload.expiresAt).toISOString() !== payload.expiresAt))
    )
      throw new Error("Credential payload is invalid or exceeds its bounds.");
  }
  return {
    async seal(
      binding: {
        workspaceId: string;
        provider: string;
        keyId: string;
        purpose?: string;
        subjectRef?: string;
        accountId?: string;
      },
      payload: CredentialPayload,
    ): Promise<SealedValue> {
      validatePayload(payload);
      const nonce = randomBytes(12);
      const cipher = createCipheriv(
        "aes-256-gcm",
        await keyBytes(keyring, binding.keyId),
        nonce,
      );
      cipher.setAAD(associatedData(binding));
      const ciphertext = Buffer.concat([
        cipher.update(JSON.stringify(payload), "utf8"),
        cipher.final(),
      ]);
      return {
        keyId: binding.keyId,
        payloadVersion: 1,
        nonce,
        ciphertext,
        authTag: cipher.getAuthTag(),
      };
    },
    async open(
      binding: {
        workspaceId: string;
        provider: string;
        keyId: string;
        purpose?: string;
        subjectRef?: string;
        accountId?: string;
      },
      sealed: SealedValue,
    ): Promise<CredentialPayload> {
      if (
        sealed.keyId !== binding.keyId ||
        sealed.payloadVersion !== 1 ||
        sealed.nonce.byteLength !== 12 ||
        sealed.authTag.byteLength !== 16
      )
        throw new Error("Encrypted publishing credential binding is invalid.");
      const decipher = createDecipheriv(
        "aes-256-gcm",
        await keyBytes(keyring, binding.keyId),
        Buffer.from(sealed.nonce),
      );
      decipher.setAAD(associatedData(binding));
      decipher.setAuthTag(Buffer.from(sealed.authTag));
      const plaintext = Buffer.concat([
        decipher.update(Buffer.from(sealed.ciphertext)),
        decipher.final(),
      ]).toString("utf8");
      let value: CredentialPayload;
      try {
        value = JSON.parse(plaintext) as CredentialPayload;
        validatePayload(value);
      } catch {
        throw new Error("Encrypted publishing credential is malformed.");
      }
      return value;
    },
  };
}

export type CredentialPurpose = "publishing" | "advertising" | "performance";
export type DurableCredentialBinding = Readonly<{
  workspaceId: string;
  provider: string;
  purpose: CredentialPurpose;
  subjectRef: string;
}>;
export type CredentialAuditActor = Readonly<{
  actorUserId: string | null;
  actorKind: "user" | "system";
}>;

function assertBinding(binding: DurableCredentialBinding): void {
  if (
    !/^[0-9a-f-]{36}$/i.test(binding.workspaceId) ||
    !/^[A-Za-z0-9._-]{1,64}$/.test(binding.provider) ||
    !/^[A-Za-z0-9._:-]{1,256}$/.test(binding.subjectRef) ||
    !["publishing", "advertising", "performance"].includes(binding.purpose)
  )
    throw new Error("Credential binding is invalid.");
}

export function createDurableCredentialVault(
  keyring: KeyringPort,
  options: { activeKeyId?: string; now?: () => Date } = {},
) {
  const now = options.now ?? (() => new Date());
  const activeKeyId = () =>
    options.activeKeyId ?? process.env.PUBLISHING_KEYRING_ACTIVE_ID ?? "";
  const cryptoVault = createCredentialVault(keyring);
  async function sealFor(
    binding: DurableCredentialBinding,
    payload: CredentialPayload,
    keyId: string,
  ): Promise<Buffer> {
    const sealed = await cryptoVault.seal(
      { ...binding, keyId },
      payload,
    );
    return Buffer.concat([
      Buffer.from(sealed.nonce),
      Buffer.from(sealed.authTag),
      Buffer.from(sealed.ciphertext),
    ]);
  }
  async function openRow(row: {
    workspaceId: string;
    provider: string;
    purpose: string;
    subjectRef: string;
    keyId: string;
    payloadVersion: number;
    sealedPayload: Buffer;
  }): Promise<CredentialPayload> {
    if (row.payloadVersion !== 1 || row.sealedPayload.byteLength < 29)
      throw new Error("Encrypted credential format is invalid.");
    const binding: DurableCredentialBinding = {
      workspaceId: row.workspaceId,
      provider: row.provider,
      purpose: row.purpose as CredentialPurpose,
      subjectRef: row.subjectRef,
    };
    assertBinding(binding);
    const sealed: SealedValue = {
      keyId: row.keyId,
      payloadVersion: 1,
      nonce: row.sealedPayload.subarray(0, 12),
      authTag: row.sealedPayload.subarray(12, 28),
      ciphertext: row.sealedPayload.subarray(28),
    };
    return cryptoVault.open({ ...binding, keyId: row.keyId }, sealed);
  }
  async function audit(
    tx: AppTx,
    binding: DurableCredentialBinding,
    credentialRef: string,
    operation: "read" | "store" | "rotate" | "replace" | "revoke",
    actor: CredentialAuditActor,
  ) {
    ensurePublishingAuditActionsRegistered();
    await appendPublishingAudit(tx, {
      workspaceId: binding.workspaceId as WorkspaceId,
      actorUserId: actor.actorUserId as UserId | null,
      actorKind: actor.actorKind,
      action: "publishing.credential.accessed",
      targetType: "credential",
      targetId: credentialRef,
      metadata: { purpose: binding.purpose, operation },
    });
  }
  return {
    store: async (
      tx: AppTx,
      binding: DurableCredentialBinding,
      payload: CredentialPayload,
      actor: CredentialAuditActor,
    ): Promise<{ credentialRef: string; revision: number; keyId: string }> => {
      assertBinding(binding);
      const keyId = activeKeyId();
      if (!/^[A-Za-z0-9._-]{1,64}$/.test(keyId))
        throw new Error("Active credential key is unavailable.");
      const sealedPayload = await sealFor(binding, payload, keyId);
      const [row] = await tx
        .insert(publishingCredentialVault)
        .values({
          ...binding,
          keyId,
          payloadVersion: 1,
          sealedPayload,
          expiresAt: payload.expiresAt ? new Date(payload.expiresAt) : null,
        })
        .returning({
          credentialRef: publishingCredentialVault.id,
          revision: publishingCredentialVault.revision,
          keyId: publishingCredentialVault.keyId,
        });
      if (!row) throw new Error("Credential was not stored.");
      await audit(tx, binding, row.credentialRef, "store", actor);
      return row;
    },
    load: async (
      tx: AppTx,
      binding: DurableCredentialBinding,
      credentialRef: string,
      actor: CredentialAuditActor,
    ): Promise<{
      payload: CredentialPayload;
      revision: number;
      keyId: string;
    } | null> => {
      assertBinding(binding);
      if (!/^[0-9a-f-]{36}$/i.test(credentialRef)) return null;
      const [row] = await tx
        .select()
        .from(publishingCredentialVault)
        .where(
          and(
            eq(publishingCredentialVault.id, credentialRef),
            eq(publishingCredentialVault.workspaceId, binding.workspaceId),
            eq(publishingCredentialVault.provider, binding.provider),
            eq(publishingCredentialVault.purpose, binding.purpose),
            eq(publishingCredentialVault.subjectRef, binding.subjectRef),
          ),
        )
        .limit(1);
      if (
        !row ||
        row.revokedAt ||
        (row.expiresAt && row.expiresAt.getTime() <= now().getTime())
      )
        return null;
      await audit(tx, binding, credentialRef, "read", actor);
      return {
        payload: await openRow(row),
        revision: row.revision,
        keyId: row.keyId,
      };
    },
    rotate: async (
      tx: AppTx,
      binding: DurableCredentialBinding,
      credentialRef: string,
      expectedRevision: number,
      actor: CredentialAuditActor,
    ): Promise<{ revision: number; keyId: string }> => {
      const current = await tx
        .select()
        .from(publishingCredentialVault)
        .where(
          and(
            eq(publishingCredentialVault.id, credentialRef),
            eq(publishingCredentialVault.workspaceId, binding.workspaceId),
            eq(publishingCredentialVault.provider, binding.provider),
            eq(publishingCredentialVault.purpose, binding.purpose),
            eq(publishingCredentialVault.subjectRef, binding.subjectRef),
            eq(publishingCredentialVault.revision, expectedRevision),
          ),
        )
        .limit(1);
      const row = current[0];
      const newKeyId = activeKeyId();
      if (!row || row.revokedAt || !/^[A-Za-z0-9._-]{1,64}$/.test(newKeyId))
        throw new Error("Credential changed or cannot be rotated.");
      const payload = await openRow(row);
      const sealedPayload = await sealFor(binding, payload, newKeyId);
      const [updated] = await tx
        .update(publishingCredentialVault)
        .set({
          keyId: newKeyId,
          sealedPayload,
          payloadVersion: 1,
          revision: row.revision + 1,
          updatedAt: now(),
        })
        .where(
          and(
            eq(publishingCredentialVault.id, credentialRef),
            eq(publishingCredentialVault.workspaceId, binding.workspaceId),
            eq(publishingCredentialVault.revision, expectedRevision),
            isNull(publishingCredentialVault.revokedAt),
          ),
        )
        .returning({
          revision: publishingCredentialVault.revision,
          keyId: publishingCredentialVault.keyId,
        });
      if (!updated) throw new Error("Credential changed during rotation.");
      await audit(tx, binding, credentialRef, "rotate", actor);
      return updated;
    },
    replace: async (
      tx: AppTx,
      binding: DurableCredentialBinding,
      credentialRef: string,
      expectedRevision: number,
      payload: CredentialPayload,
      actor: CredentialAuditActor,
    ): Promise<{ revision: number; keyId: string }> => {
      assertBinding(binding);
      const keyId = activeKeyId();
      if (!/^[A-Za-z0-9._-]{1,64}$/.test(keyId))
        throw new Error("Active credential key is unavailable.");
      const sealedPayload = await sealFor(binding, payload, keyId);
      const [updated] = await tx
        .update(publishingCredentialVault)
        .set({
          keyId,
          sealedPayload,
          payloadVersion: 1,
          expiresAt: payload.expiresAt ? new Date(payload.expiresAt) : null,
          revision: expectedRevision + 1,
          updatedAt: now(),
        })
        .where(
          and(
            eq(publishingCredentialVault.id, credentialRef),
            eq(publishingCredentialVault.workspaceId, binding.workspaceId),
            eq(publishingCredentialVault.provider, binding.provider),
            eq(publishingCredentialVault.purpose, binding.purpose),
            eq(publishingCredentialVault.subjectRef, binding.subjectRef),
            eq(publishingCredentialVault.revision, expectedRevision),
            isNull(publishingCredentialVault.revokedAt),
          ),
        )
        .returning({
          revision: publishingCredentialVault.revision,
          keyId: publishingCredentialVault.keyId,
        });
      if (!updated) throw new Error("Credential changed before replacement.");
      await audit(tx, binding, credentialRef, "replace", actor);
      return updated;
    },
    revoke: async (
      tx: AppTx,
      binding: DurableCredentialBinding,
      credentialRef: string,
      actor: CredentialAuditActor,
    ): Promise<void> => {
      assertBinding(binding);
      await tx
        .update(publishingCredentialVault)
        .set({
          revokedAt: now(),
          revision: sql`${publishingCredentialVault.revision} + 1`,
          updatedAt: now(),
        })
        .where(
          and(
            eq(publishingCredentialVault.id, credentialRef),
            eq(publishingCredentialVault.workspaceId, binding.workspaceId),
            eq(publishingCredentialVault.provider, binding.provider),
            eq(publishingCredentialVault.purpose, binding.purpose),
            eq(publishingCredentialVault.subjectRef, binding.subjectRef),
          ),
        );
      await audit(tx, binding, credentialRef, "revoke", actor);
    },
  };
}
