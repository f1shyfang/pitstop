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

it.each(["settled", "unresolved"] as const)(
  "releases hidden decided reviews but protects pending commands after 50 %s reviews",
  (mode) => {
    const host = new WorkspaceChatRecovery();
    for (let i = 0; i < 50; i++) {
      const value = proposalReviewMemory(host, String(i));
      value.attach();
      value.update({ open: true });
      value.update(
        mode === "settled"
          ? {
              open: false,
              result: {
                proposalId: "20000000-0000-4000-8000-000000000001",
                state: "rejected",
                version: 2,
                campaignId: null,
              },
            }
          : {
              open: false,
              pending: {
                action: "accept",
                key: "retained",
                body: '{"expectedVersion":1,"reviewedDraft":{}}',
                version: 1,
              },
              uncertain: true,
            },
      );
      value.expires = 0;
    }
    const next = proposalReviewMemory(host, "next");
    next.attach();
    next.update({ open: true });
    expect(next.retained).toBe(mode === "settled");
    expect(next.state.open).toBe(mode === "settled");
  },
);

it("lets a refused review retry when a finished slot is released, retaining edited and uncertain work", () => {
  const host = new WorkspaceChatRecovery();
  const reviews = Array.from({ length: 50 }, (_, index) =>
    proposalReviewMemory(host, String(index)),
  );
  for (const entry of reviews) {
    entry.attach();
    entry.update({ open: true, draft: { objectiveText: "Edited" } });
  }
  const [editing, saving, finished] = reviews;
  editing.update({ open: false });
  saving.busy = true;
  saving.update({
    open: false,
    pending: {
      action: "reject",
      key: "retain",
      version: 1,
      body: '{"expectedVersion":1}',
    },
  });
  const blocked = proposalReviewMemory(host, "blocked");
  blocked.update({ open: true });
  expect(blocked.retained).toBe(false);
  finished.update({
    open: false,
    result: {
      state: "accepted",
      proposalId: "id",
      version: 2,
      campaignId: "campaign",
    },
  });
  blocked.update({ open: true });
  expect(blocked.retained).toBe(true);
  expect(blocked.state.open).toBe(true);
  expect(proposalReviewMemory(host, "0").state.draft?.objectiveText).toBe(
    "Edited",
  );
  expect(proposalReviewMemory(host, "1").state.pending?.key).toBe("retain");
  expect(finished.state.draft).toBeNull();
  expect(finished.state.result?.version).toBe(2);
  expect(proposalReviewMemory(host, "2")).not.toBe(finished);
});

it("frees hidden unchanged or unreadable reviews without detaching their history pointers", () => {
  const host = new WorkspaceChatRecovery();
  for (let i = 0; i < 55; i++) {
    const key = String(i);
    const value = proposalReviewMemory(host, key);
    value.attach();
    value.update({ open: true });
    expect(value.retained).toBe(true);
    if (i % 2 === 0) value.update({ error: "Current proposal unavailable" });
    else {
      const draft = { objectiveText: "Unchanged" };
      value.update({
        draft,
        detail: {
          id: key,
          threadId: "thread",
          requestId: "request",
          messageId: "reply",
          version: 1,
          state: "proposed",
          draft,
          acceptedCampaignId: null,
        },
      });
    }
    value.update({ open: false });
    expect(proposalReviewMemory(host, key)).not.toBe(value);
  }
});
