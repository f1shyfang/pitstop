import { z } from "zod";
import {
  type CreativePrincipal,
  type CreativeTransaction,
  languageChoice,
} from "../domain/contracts";
import type { WritingLanguage } from "../domain/writing-language";
import { resolveWritingLanguage } from "./writing-language";

export const createScriptSchema = z
  .object({
    expectedCreativeVersion: z.number().int().positive(),
    body: z.string().trim().min(1).max(10_000),
    language: languageChoice.default("workspace"),
  })
  .strict();

export type ScriptInput = z.infer<typeof createScriptSchema>;
export type ScriptRevision = {
  id: string;
  revision: number;
  creativeId: string;
  language: string;
  writingLanguage?: WritingLanguage;
  body: string;
  createdAt: string;
};

export interface ScriptRepository {
  append(
    tx: CreativeTransaction,
    input: {
      principal: CreativePrincipal;
      creativeId: string;
      value: Omit<ScriptInput, "language"> & {
        writingLanguage: WritingLanguage;
      };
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
    async append(
      tx: CreativeTransaction,
      principal: CreativePrincipal,
      creativeId: string,
      value: ScriptInput,
    ) {
      const { language, ...draft } = value;
      const writingLanguage = await resolveWritingLanguage(
        tx,
        principal,
        language,
      );
      return repository.append(tx, {
        principal,
        creativeId,
        value: { ...draft, writingLanguage },
      });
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
