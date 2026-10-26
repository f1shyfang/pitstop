import { randomUUID } from "node:crypto";
import { describe, expect, it, vi } from "vitest";
import type { AppTx } from "@/lib/db";
import type { PerformanceActorContext } from "../domain/contracts";
import {
  performanceIdentityPort,
  runPerformanceHandlerInTransaction,
} from "./identity-runtime";
import { readAnalytics } from "./repository";

describe("Performance Identity transaction binding", () => {
  it("keeps the locked Identity AppTx through handler resolution and repository reads", async () => {
    const transaction = { execute: vi.fn(async () => []) };
    const request = new Request(
      "https://slowlane.invalid/api/workspaces/test/performance/summary",
    );
    const context: PerformanceActorContext = {
      actorId: randomUUID(),
      workspaceId: randomUUID(),
      permissions: new Set(["performance:read", "performance:write"]),
      analyticsEntitled: true,
      entitlementVersion:
        "consumer-contract-approved@2026-01-01T00:00:00.000Z/2026-02-01T00:00:00.000Z",
      membershipVersion: 1,
      transaction: transaction as unknown as AppTx,
    };
    const data = await runPerformanceHandlerInTransaction(
      request,
      transaction as unknown as AppTx,
      context,
      async (scopedRequest) => {
        const resolved = await performanceIdentityPort.resolve(
          scopedRequest,
          "performance:read",
        );
        return Response.json(
          await readAnalytics(resolved, {
            from: new Date("2026-01-01Z"),
            to: new Date("2026-01-02Z"),
          }),
        );
      },
    );
    expect((data as { completeness: string }).completeness).toBe("partial");
    expect(transaction.execute).toHaveBeenCalledTimes(1);
  });
});
