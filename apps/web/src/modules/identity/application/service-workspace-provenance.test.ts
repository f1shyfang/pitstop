import { afterEach, describe, expect, it, vi } from "vitest";

vi.mock("server-only", () => ({}));

import { IdentityError } from "@/lib/api/errors";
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

function queryTx(rows: unknown[]) {
  let queryIndex = 0;
  const calls: string[] = [];
  const tx = {
    execute: vi.fn(async () => {
      calls.push("lock");
    }),
    select: vi.fn(() => {
      const query = {
        from: vi.fn(() => query),
        where: vi.fn(() => query),
        limit: vi.fn(async () => {
          calls.push("read");
          return rows[queryIndex++] as never;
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
      [{ id: workspaceId, version: 7, ownerUserId: owner }],
      [{ id: membershipId, userId: owner }],
    ]);
    const result = await requireServiceOwnerProvenanceInTransaction(
      tx,
      capability(),
      { workspaceId, initiatorUserId: owner },
    );

    expect(calls).toEqual(["lock", "read", "read"]);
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
    await expect(
      requireServiceOwnerProvenanceInTransaction(malformedTx, capability(), {
        workspaceId: "",
        initiatorUserId: owner,
      }),
    ).rejects.toBeInstanceOf(IdentityError);
    expect(calls).toEqual([]);

    const { tx: wrongOwner } = queryTx([
      [{ id: workspaceId, version: 1, ownerUserId: "other" }],
      [{ id: membershipId, userId: owner }],
    ]);
    await expect(
      requireServiceOwnerProvenanceInTransaction(wrongOwner, capability(), {
        workspaceId,
        initiatorUserId: owner,
      }),
    ).rejects.toMatchObject({ code: "FORBIDDEN" });

    const { tx: badVersion } = queryTx([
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
    const { tx } = queryTx([
      [{ id: workspaceId, version: 1, ownerUserId: owner }],
      [{ id: membershipId, userId: owner }],
    ]);
    const issued = capability();
    // The normal helper checks before the select. A query fake changes process
    // configuration during the real post-lock select to exercise the recheck.
    const changedTx = new Proxy(tx as object, {
      get(target, property) {
        if (property === "select")
          return () => {
            process.env.INTERNAL_JOB_SCOPES = "";
            return (target as { select: () => unknown }).select();
          };
        return Reflect.get(target, property);
      },
    }) as never;
    await expect(
      requireServiceOwnerProvenanceInTransaction(changedTx, issued, {
        workspaceId,
        initiatorUserId: owner,
      }),
    ).rejects.toMatchObject({ code: "FORBIDDEN" });
  });
});
