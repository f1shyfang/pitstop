import { expect, it, vi } from "vitest";
import type { AppTx } from "@/lib/db";
import { socialIdentity } from "@/modules/identity/application/social-access";
import type { SocialAccess } from "./ports";
import {
  buildPreparation,
  buildRecoveryPreparation,
  confirmPreview,
  preparePreview,
} from "./preparation";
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

it("denies paid preparation, recovery, preview and confirmation before reading sources without a read grant", async () => {
  const tx = {} as AppTx;
  const policy = {} as SourcePolicy;
  const { operationId } = command;
  const authorize = vi.mocked(socialIdentity.authorize);
  const actions = [
    () => buildPreparation(tx, access, command, policy),
    () =>
      buildRecoveryPreparation(
        tx,
        access,
        { ...command, revisionId: "revision", expectedSelectionVersion: 0 },
        policy,
      ),
    () =>
      preparePreview(tx, access, { operationId, previewId: "preview" }, policy),
    () =>
      confirmPreview(
        tx,
        access,
        { contextId: "context", previewId: "preview", signature: "signed" },
        policy,
      ),
  ];
  for (const act of actions) {
    authorize
      .mockResolvedValueOnce(access)
      .mockRejectedValueOnce(new Error("missing read"));
    await expect(act()).rejects.toThrow("missing read");
    expect(authorize).toHaveBeenLastCalledWith(tx, access, "read");
  }
});
