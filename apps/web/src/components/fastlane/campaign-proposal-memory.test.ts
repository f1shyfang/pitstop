import { afterEach, expect, it, vi } from "vitest";
import { proposalReviewMemory } from "./campaign-proposal-memory";
import { WorkspaceChatRecovery } from "./workspace-chat-recovery";

afterEach(() => vi.restoreAllMocks());
it("does not consume recovery slots for unopened history, and fails closed at the inspected bound", () => {
  const host = new WorkspaceChatRecovery();
  const unopened = Array.from({ length: 100 }, (_, i) =>
    proposalReviewMemory(host, String(i)),
  );
  for (let i = 0; i < 50; i++) unopened[i].update({ open: true });
  unopened[99].update({ open: true });
  expect(unopened[99].retained).toBe(false);
  expect(unopened[99].state.open).toBe(false);
  expect(proposalReviewMemory(host, "1")).toBe(unopened[1]);
});
it("preserves mounted and unresolved reviews, expires only idle settled text, and fences authority epochs", () => {
  const host = new WorkspaceChatRecovery(),
    entry = proposalReviewMemory(host, "first");
  entry.attach();
  entry.update({ open: true, draft: { objectiveText: "Private text" } });
  entry.expires = 0;
  expect(proposalReviewMemory(host, "first")).toBe(entry);
  entry.detach();
  entry.expires = 0;
  entry.update({
    pending: {
      action: "accept",
      key: "key",
      body: '{"expectedVersion":1}',
      version: 1,
    },
  });
  expect(proposalReviewMemory(host, "first")).toBe(entry);
  entry.update({ pending: null });
  expect(proposalReviewMemory(host, "first")).not.toBe(entry);
  host.epoch++;
  expect(proposalReviewMemory(host, "first").state.draft).toBeNull();
});
