import { afterEach, describe, expect, it, vi } from "vitest";

vi.mock("server-only", () => ({}));

import {
  requireServiceCapability,
  type ServiceCapability,
} from "@/lib/jobs/service";
import { requireServiceOwnerProvenanceInTransaction } from "./service-workspace-provenance";

const owner = "10000000-0000-4000-8000-000000000001";
const workspaceId = "20000000-0000-4000-8000-000000000001";
const membershipId = "30000000-0000-4000-8000-000000000001";
const token = "identity-owner-provenance-unit-token-0123456789";

function capability(): ServiceCapability {
  process.env.INTERNAL_JOB_TOKEN = token;
  process.env.INTERNAL_JOB_SCOPES = "identity.jobs.run";
  return requireServiceCapability(
    new Request("http://localhost/internal", {
      headers: { authorization: `Bearer ${token}` },
    }),
    "identity.jobs.run",
  );
}

function queryTx(rows: unknown[], afterRead?: (index: number) => void) {
  let queryIndex = 0;
  let selectIndex = 0;
  const calls: string[] = [];
  const tx = {
    execute: vi.fn(async () => {
      calls.push("lock");
    }),
    select: vi.fn(() => {
      calls.push(`select-${selectIndex++}`);
      const query = {
        from: vi.fn(() => query),
        where: vi.fn(() => query),
        limit: vi.fn(async () => {
          calls.push("read");
          const index = queryIndex++;
          const result = rows[index] as never;
          afterRead?.(index);
          return result;
        }),
      };
      return query;
    }),
    insert: vi.fn(() => {
      throw new Error("provenance must not write");
    }),
    update: vi.fn(() => {
      throw new Error("provenance must not write");
    }),
    delete: vi.fn(() => {
      throw new Error("provenance must not write");
    }),
  };
  return { tx: tx as never, calls, raw: tx };
}

describe("service workspace owner provenance", () => {
  const previousToken = process.env.INTERNAL_JOB_TOKEN;
  const previousScopes = process.env.INTERNAL_JOB_SCOPES;
  afterEach(() => {
    if (previousToken === undefined) delete process.env.INTERNAL_JOB_TOKEN;
    else process.env.INTERNAL_JOB_TOKEN = previousToken;
    if (previousScopes === undefined) delete process.env.INTERNAL_JOB_SCOPES;
    else process.env.INTERNAL_JOB_SCOPES = previousScopes;
  });

  it("returns a frozen tuple derived from persisted rows after the owner fence", async () => {
    const { tx, calls, raw } = queryTx([
      [{ id: workspaceId, ownerUserId: owner }],
      [{ userId: owner }],
      [{ id: workspaceId, version: 7, ownerUserId: owner }],
      [{ id: membershipId, userId: owner }],
    ]);
    const result = await requireServiceOwnerProvenanceInTransaction(
      tx,
      capability(),
      { workspaceId, initiatorUserId: owner },
    );

    expect(calls).toEqual([
      "lock",
      "select-0",
      "read",
      "select-1",
      "read",
      "select-2",
      "read",
      "select-3",
      "read",
    ]);
    expect(Object.isFrozen(result)).toBe(true);
    expect(result).toEqual({
      workspaceId,
      workspaceVersion: 7,
      ownerUserId: owner,
      initiatorUserId: owner,
      membershipId,
      purpose: "identity.jobs.run",
    });
    expect(raw.insert).not.toHaveBeenCalled();
    expect(raw.update).not.toHaveBeenCalled();
    expect(raw.delete).not.toHaveBeenCalled();
  });

  it("rejects forged capabilities before touching the transaction", async () => {
    const { tx, calls } = queryTx([]);
    const forged = { purpose: "identity.jobs.run" } as ServiceCapability;
    await expect(
      requireServiceOwnerProvenanceInTransaction(tx, forged, {
        workspaceId,
        initiatorUserId: owner,
      }),
    ).rejects.toMatchObject({ code: "FORBIDDEN" });
    expect(calls).toEqual([]);
  });

  it("rejects malformed scope and inconsistent persisted owner/version rows", async () => {
    const { tx: malformedTx, calls } = queryTx([]);
    for (const scope of [
      { workspaceId: "", initiatorUserId: owner },
      { workspaceId: "bad-workspace", initiatorUserId: owner },
      { workspaceId, initiatorUserId: "bad-user" },
    ])
      await expect(
        requireServiceOwnerProvenanceInTransaction(
          malformedTx,
          capability(),
          scope,
        ),
      ).rejects.toMatchObject({
        code: "NOT_FOUND",
        message: "Resource not found.",
      });
    expect(calls).toEqual([]);

    const { tx: wrongOwner } = queryTx([
      [{ id: workspaceId, ownerUserId: "other" }],
      [{ userId: owner }],
    ]);
    await expect(
      requireServiceOwnerProvenanceInTransaction(wrongOwner, capability(), {
        workspaceId,
        initiatorUserId: owner,
      }),
    ).rejects.toMatchObject({ code: "FORBIDDEN" });

    const { tx: badVersion } = queryTx([
      [{ id: workspaceId, ownerUserId: owner }],
      [{ userId: owner }],
      [{ id: workspaceId, version: 0, ownerUserId: owner }],
      [{ id: membershipId, userId: owner }],
    ]);
    await expect(
      requireServiceOwnerProvenanceInTransaction(badVersion, capability(), {
        workspaceId,
        initiatorUserId: owner,
      }),
    ).rejects.toMatchObject({ code: "NOT_FOUND" });
  });

  it("rechecks enabled purpose after owner resolution", async () => {
    const { tx } = queryTx(
      [[{ id: workspaceId, ownerUserId: owner }], [{ userId: owner }]],
      (index) => {
        if (index === 1) process.env.INTERNAL_JOB_SCOPES = "";
      },
    );
    const issued = capability();
    await expect(
      requireServiceOwnerProvenanceInTransaction(tx, issued, {
        workspaceId,
        initiatorUserId: owner,
      }),
    ).rejects.toMatchObject({ code: "FORBIDDEN" });
  });
});
