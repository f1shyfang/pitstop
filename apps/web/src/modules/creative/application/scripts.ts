import { z } from "zod";
import type {
  CreativePrincipal,
  CreativeTransaction,
} from "../domain/contracts";

export const createScriptSchema = z
  .object({
    expectedCreativeVersion: z.number().int().positive(),
    body: z.string().trim().min(1).max(10_000),
    language: z.enum(["en", "es", "fr", "de"]),
  })
  .strict();

export type ScriptInput = z.infer<typeof createScriptSchema>;
export type ScriptRevision = {
  id: string;
  revision: number;
  creativeId: string;
  language: string;
  body: string;
  createdAt: string;
};

export interface ScriptRepository {
  append(
    tx: CreativeTransaction,
    input: {
      principal: CreativePrincipal;
      creativeId: string;
      value: ScriptInput;
    },
  ): Promise<ScriptRevision>;
  getExact(
    tx: CreativeTransaction,
    input: { workspaceId: string; creativeId: string; scriptId: string },
  ): Promise<ScriptRevision | null>;
}

export class ScriptConflictError extends Error {
  constructor() {
    super(
      "Creative changed in another session. Reload before saving this script.",
    );
    this.name = "ScriptConflictError";
  }
}

export function createScriptService(repository: ScriptRepository) {
  return {
    append(
      tx: CreativeTransaction,
      principal: CreativePrincipal,
      creativeId: string,
      value: ScriptInput,
    ) {
      return repository.append(tx, { principal, creativeId, value });
    },
    getExact(
      tx: CreativeTransaction,
      principal: CreativePrincipal,
      creativeId: string,
      scriptId: string,
    ) {
      return repository.getExact(tx, {
        workspaceId: principal.workspaceId,
        creativeId,
        scriptId,
      });
    },
  };
}
