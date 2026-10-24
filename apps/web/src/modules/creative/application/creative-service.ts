import { createHash } from "node:crypto";
import {
  CreativeAuthorizationError,
  CreativeNotFoundError,
  type CreativePrincipal,
  type CreativeRepository,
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
    async createCreative(principal: CreativePrincipal, input: CreateCreative) {
      requirePermission(principal, "write");
      return await repository.createCreative(principal, input);
    },
    async listCreatives(principal: CreativePrincipal, limit: number) {
      requirePermission(principal, "read");
      return await repository.listCreatives(principal, Math.max(1, Math.min(100, limit)));
    },
    async createVariant(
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
      return repository.createVariant(principal, creativeId, {
        ...input,
        input: { ...input.input, snapshotHash: hashCreativeInput(snapshot) },
      });
    },
  };
}
