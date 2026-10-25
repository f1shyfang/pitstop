import { createHash } from "node:crypto";
import {
  CreativeAuthorizationError,
  CreativeConflictError,
  CreativeNotFoundError,
  type CreativePrincipal,
  type CreativeRepository,
  type CreativeTransaction,
  type CreateCreative,
  type CreateVariant,
} from "../domain/contracts";

function canonical(value: unknown): string {
  if (Array.isArray(value)) return `[${value.map(canonical).join(",")}]`;
  if (value && typeof value === "object") {
    const entries = Object.entries(value as Record<string, unknown>).sort(
      ([left], [right]) => left.localeCompare(right),
    );
    return `{${entries.map(([key, item]) => `${JSON.stringify(key)}:${canonical(item)}`).join(",")}}`;
  }
  return JSON.stringify(value) ?? "null";
}

export function hashCreativeInput(value: unknown): string {
  return createHash("sha256").update(canonical(value)).digest("hex");
}

function requirePermission(
  principal: CreativePrincipal,
  permission: "read" | "write",
) {
  if (!principal.permissions.has(permission)) throw new CreativeAuthorizationError();
}

export function createCreativeService(repository: CreativeRepository) {
  return {
    async createCreative(tx: CreativeTransaction, principal: CreativePrincipal, input: CreateCreative) {
      requirePermission(principal, "write");
      return await repository.createCreative(tx, principal, input);
    },
    async listCreatives(tx: CreativeTransaction, principal: CreativePrincipal, limit: number) {
      requirePermission(principal, "read");
      return await repository.listCreatives(tx, principal, Math.max(1, Math.min(100, limit)));
    },
    async updateCreativeTitle(tx: CreativeTransaction, principal: CreativePrincipal, creativeId: string, expectedVersion: number, title: string) {
      requirePermission(principal, "write");
      if (!/^[0-9a-f-]{36}$/i.test(creativeId)) throw new CreativeNotFoundError();
      const creative = await repository.updateCreativeTitle(tx, principal, creativeId, expectedVersion, title);
      if (!creative) throw new CreativeConflictError();
      return creative;
    },
    async createVariant(
      tx: CreativeTransaction,
      principal: CreativePrincipal,
      creativeId: string,
      input: CreateVariant,
    ) {
      requirePermission(principal, "write");
      if (!/^[0-9a-f-]{36}$/i.test(creativeId)) throw new CreativeNotFoundError();
      const snapshot = {
        creativeId,
        parentVariantId: input.parentVariantId ?? null,
        input: input.input,
        script: input.script ?? null,
        language: input.language,
      };
      return repository.createVariant(tx, principal, creativeId, {
        ...input,
        input: { ...input.input, snapshotHash: hashCreativeInput(snapshot) },
      });
    },
  };
}
