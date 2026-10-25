import { describe, expect, it } from "vitest";
import { performanceJobRequestSchema } from "./jobs";

describe("performance job route request", () => {
  it("accepts persisted job ids and bounded limits only", () => {
    expect(performanceJobRequestSchema.safeParse({ limit: 20 }).success).toBe(
      true,
    );
    expect(
      performanceJobRequestSchema.safeParse({
        jobIds: ["f79d6c07-d2ba-43fa-9675-9f28d2e06a38"],
      }).success,
    ).toBe(true);
    expect(
      performanceJobRequestSchema.safeParse({
        workspaceId: "f79d6c07-d2ba-43fa-9675-9f28d2e06a38",
        initiatorUserId: "f79d6c07-d2ba-43fa-9675-9f28d2e06a38",
      }).success,
    ).toBe(false);
    expect(performanceJobRequestSchema.safeParse({ limit: 21 }).success).toBe(
      false,
    );
  });
});
