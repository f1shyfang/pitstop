import { createHash } from "node:crypto";
import {
  type CreateCreative,
  type CreateVariantRequest,
  CreativeAuthorizationError,
  CreativeConflictError,
  type CreativeListQuery,
  CreativeNotFoundError,
  type CreativePrincipal,
  type CreativeRepository,
  type CreativeTransaction,
} from "../domain/contracts";
import type { GenerationCapabilityPort } from "./generation-jobs";
import { resolveWritingLanguage } from "./writing-language";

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
  if (!principal.permissions.has(permission))
    throw new CreativeAuthorizationError();
}

export function createCreativeService(
  repository: CreativeRepository,
  capabilities?: Pick<GenerationCapabilityPort, "list">,
) {
  return {
    async createCreative(
      tx: CreativeTransaction,
      principal: CreativePrincipal,
      input: CreateCreative,
    ) {
      requirePermission(principal, "write");
      return await repository.createCreative(tx, principal, input);
    },
    async listCreatives(
      tx: CreativeTransaction,
      principal: CreativePrincipal,
      query: CreativeListQuery,
    ) {
      requirePermission(principal, "read");
      return await repository.listCreatives(tx, principal, {
        ...query,
        limit: Math.max(1, Math.min(100, query.limit)),
        search: query.search?.trim().slice(0, 200),
      });
    },
    async updateCreativeTitle(
      tx: CreativeTransaction,
      principal: CreativePrincipal,
      creativeId: string,
      expectedVersion: number,
      title: string,
    ) {
      requirePermission(principal, "write");
      if (!/^[0-9a-f-]{36}$/i.test(creativeId))
        throw new CreativeNotFoundError();
      const creative = await repository.updateCreativeTitle(
        tx,
        principal,
        creativeId,
        expectedVersion,
        title,
      );
      if (!creative) throw new CreativeConflictError();
      return creative;
    },
    async getCreative(
      tx: CreativeTransaction,
      principal: CreativePrincipal,
      creativeId: string,
    ) {
      requirePermission(principal, "read");
      if (!/^[0-9a-f-]{36}$/i.test(creativeId))
        throw new CreativeNotFoundError();
      const creative = await repository.getCreative(tx, principal, creativeId);
      if (!creative) throw new CreativeNotFoundError();
      return creative;
    },
    async listVariants(
      tx: CreativeTransaction,
      principal: CreativePrincipal,
      creativeId: string,
    ) {
      requirePermission(principal, "read");
      if (!/^[0-9a-f-]{36}$/i.test(creativeId))
        throw new CreativeNotFoundError();
      const variants = await repository.listVariants(tx, principal, creativeId);
      if (!variants) throw new CreativeNotFoundError();
      return variants;
    },
    async archiveCreative(
      tx: CreativeTransaction,
      principal: CreativePrincipal,
      creativeId: string,
      expectedVersion: number,
    ) {
      if (!principal.permissions.has("archive"))
        throw new CreativeAuthorizationError();
      if (!/^[0-9a-f-]{36}$/i.test(creativeId))
        throw new CreativeNotFoundError();
      const creative = await repository.archiveCreative(
        tx,
        principal,
        creativeId,
        expectedVersion,
      );
      if (!creative) throw new CreativeConflictError();
      return creative;
    },
    async createVariant(
      tx: CreativeTransaction,
      principal: CreativePrincipal,
      creativeId: string,
      input: CreateVariantRequest,
    ) {
      requirePermission(principal, "write");
      if (!/^[0-9a-f-]{36}$/i.test(creativeId))
        throw new CreativeNotFoundError();
      const option = input.input.options?.language;
      // API callers may send a top-level choice or omit both controls. Resolve
      // the mode from the saved creative, not the editable draft payload.
      let bindOption = option !== undefined;
      if (!bindOption) {
        const videoLanguage =
          input.language !== undefined ||
          (await capabilities?.list?.())?.some(
            (item) =>
              item.formatKey === "ai" &&
              item.modeKey === "ai:video" &&
              item.available &&
              item.options.includes("language"),
          );
        if (videoLanguage) {
          const parent = await repository.getCreative(
            tx,
            principal,
            creativeId,
          );
          if (!parent) throw new CreativeNotFoundError();
          bindOption =
            parent.formatKey === "ai" && parent.modeKey === "ai:video";
        }
      }
      const choice =
        input.language ??
        option ??
        (input.script || bindOption ? "workspace" : undefined);
      const writingLanguage = choice
        ? await resolveWritingLanguage(tx, principal, choice)
        : undefined;
      const draft = {
        ...input.input,
        ...(writingLanguage ? { writingLanguage } : {}),
        ...(bindOption && writingLanguage
          ? {
              options: {
                ...input.input.options,
                language: writingLanguage.code,
              },
            }
          : {}),
      };
      const snapshot = {
        creativeId,
        parentVariantId: input.parentVariantId ?? null,
        input: draft,
        script: input.script ?? null,
        language: writingLanguage?.code ?? "en",
      };
      return repository.createVariant(tx, principal, creativeId, {
        ...input,
        language: snapshot.language,
        input: { ...draft, snapshotHash: hashCreativeInput(snapshot) },
      });
    },
  };
}
