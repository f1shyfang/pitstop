import { expect, it, vi } from "vitest";
import type { AppTx } from "@/lib/db";
import type { SocialAccess } from "./ports";
import { buildPreparation } from "./preparation";
import type { SourcePolicy } from "./source-authorization";

vi.mock("@/modules/identity/application/social-access", () => ({
  socialIdentity: { authorize: vi.fn(async (_tx, access) => access) },
}));
const access = { permission: "generate" } as SocialAccess;
const command = {
  operationId: "operation",
  briefId: "brief",
  briefRevision: "r1",
  mode: "rag" as const,
  exclusions: [],
  briefProcessing: "allowed" as const,
};
it("fails before loading a brief for missing generation grants or RAG adapter", async () => {
  const tx = {} as AppTx;
  const policy = {} as SourcePolicy;
  await expect(
    buildPreparation(tx, { ...access, permission: "read" }, command, policy),
  ).rejects.toThrow("FORBIDDEN");
  await expect(buildPreparation(tx, access, command, policy)).rejects.toThrow(
    "RETRIEVAL_UNAVAILABLE",
  );
  await expect(
    buildPreparation(
      tx,
      access,
      { ...command, exclusions: ["a", "a"] },
      policy,
    ),
  ).rejects.toThrow("INVALID_PREPARATION");
});
