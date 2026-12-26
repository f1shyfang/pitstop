import { randomUUID } from "node:crypto";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type { Actor } from "@/lib/auth/actor";
import { requireWorkspaceInTransaction } from "@/lib/auth/workspace";
import type { AppTx } from "@/lib/db";
import {
  type ServiceCapability,
  serviceCapabilityForCli,
} from "@/lib/jobs/service";
import { workspaceId as asWorkspaceId, userId } from "../domain/ids";
import { resolveDatasetBindingInTransaction } from "./dataset-bindings";
import { socialIdentity } from "./social-access";

vi.mock("@/lib/auth/workspace", () => ({
  requireWorkspaceInTransaction: vi.fn(),
}));
vi.mock("./dataset-bindings", () => ({
  resolveDatasetBindingInTransaction: vi.fn(),
}));

const actor = {
  userId: userId(randomUUID()),
  clerkUserId: "user_member",
  sessionId: "session",
} as Actor;
const workspaceId = randomUUID();
const scope = { workspaceId, actor };
const access = {
  datasetWorkspaceId: randomUUID(),
  bindingVersion: 7,
  membershipVersion: 9,
};
const mapping = { membershipId: randomUUID(), clerkId: actor.clerkUserId };
const execute = vi.fn();
const tx = { execute } as unknown as AppTx;

describe("social Identity permission boundaries", () => {
  beforeEach(() => {
    vi.mocked(resolveDatasetBindingInTransaction).mockResolvedValue({
      workspaceId: asWorkspaceId(workspaceId),
      actorId: actor.userId,
      datasetRole: "consumer",
      ...access,
    });
    execute.mockResolvedValueOnce([mapping]);
  });
  afterEach(() => {
    vi.unstubAllEnvs();
    vi.resetAllMocks();
  });

  it.each(["read", "write", "generate"] as const)(
    "requires the specific %s grant",
    async (permission) => {
      execute.mockResolvedValueOnce([
        { read: false, write: false, generate: false, [permission]: true },
      ]);
      expect(await socialIdentity.authorize(tx, scope, permission)).toEqual({
        ...scope,
        ...access,
        permission,
      });
      expect(resolveDatasetBindingInTransaction).toHaveBeenCalledWith(
        tx,
        actor,
        workspaceId,
      );
      for (const other of ["read", "write", "generate"] as const) {
        if (other === permission) continue;
        execute
          .mockResolvedValueOnce([mapping])
          .mockResolvedValueOnce([{ [permission]: true }]);
        await expect(
          socialIdentity.authorize(tx, scope, other),
        ).rejects.toMatchObject({ code: "FORBIDDEN" });
      }
    },
  );

  it("reserves grant management for the current owner without requiring self-grants", async () => {
    await socialIdentity.authorize(tx, scope, "manage_grants");
    expect(requireWorkspaceInTransaction).toHaveBeenCalledWith(
      tx,
      actor,
      workspaceId,
      "owner",
    );
    expect(execute).toHaveBeenCalledTimes(1);
  });

  it("rejects a missing session, a replaced Clerk mapping and absent grants", async () => {
    const invalid = (sessionId: string, clerkUserId: string) =>
      socialIdentity.authorize(
        tx,
        { ...scope, actor: { ...actor, sessionId, clerkUserId } },
        "read",
      );
    await expect(invalid("", actor.clerkUserId)).rejects.toMatchObject({
      code: "UNAUTHENTICATED",
    });
    await expect(
      invalid(actor.sessionId, "another_subject"),
    ).rejects.toMatchObject({ code: "NOT_FOUND" });
    execute.mockResolvedValueOnce([mapping]).mockResolvedValueOnce([]);
    await expect(
      socialIdentity.authorize(tx, scope, "generate"),
    ).rejects.toMatchObject({ code: "FORBIDDEN" });
  });

  it("rejects invalid dispatch scopes and job locators before reading any records", async () => {
    vi.stubEnv("INTERNAL_JOB_SCOPES", "billing.jobs.run,creative.jobs.run");
    vi.stubEnv("INTERNAL_JOB_TOKEN", randomUUID());
    const id = {
      workspaceId,
      actorId: actor.userId,
      operationId: randomUUID(),
    };
    for (const service of [
      { purpose: "creative.jobs.run" } as ServiceCapability,
      serviceCapabilityForCli("billing.jobs.run"),
    ]) {
      await expect(
        socialIdentity.authorizeDispatch(tx, service, id),
      ).rejects.toMatchObject({ code: "FORBIDDEN" });
    }
    await expect(
      socialIdentity.authorizeDispatch(
        tx,
        serviceCapabilityForCli("creative.jobs.run"),
        { ...id, operationId: "unknown" },
      ),
    ).rejects.toMatchObject({ code: "VALIDATION_ERROR" });
    expect(execute).not.toHaveBeenCalled();
  });
});
