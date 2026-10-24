import { describe, expect, it } from "vitest";
import { WorkspaceFence } from "./workspace-fence";

describe("workspace response fence", () => {
  it("rejects an actor A response after switching to actor B or signing out", () => {
    const fence = new WorkspaceFence("clerk_actor_a");
    const actorA = fence.begin();
    fence.setSubject("clerk_actor_b");
    expect(fence.isCurrent(actorA)).toBe(false);
    const actorB = fence.begin();
    fence.setSubject(null);
    expect(fence.isCurrent(actorB)).toBe(false);
  });
  it("invalidates old tenant requests at switch start and fences late selection results", () => {
    const fence = new WorkspaceFence("clerk_actor_a");
    const workspaceA = fence.begin();
    const selectionB = fence.begin();
    expect(fence.isCurrent(workspaceA)).toBe(false);
    const selectionC = fence.begin();
    expect(fence.isCurrent(selectionB)).toBe(false);
    expect(fence.isCurrent(selectionC)).toBe(true);
  });
});
