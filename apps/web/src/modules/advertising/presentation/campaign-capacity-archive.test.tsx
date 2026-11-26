// @vitest-environment jsdom
import {
  act,
  cleanup,
  fireEvent,
  render,
  screen,
  waitFor,
} from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

const state = vi.hoisted(() => ({ request: vi.fn() }));
vi.mock("@/lib/client/api-fetch", async (importOriginal) => ({
  ...(await importOriginal<typeof import("@/lib/client/api-fetch")>()),
  useWorkspaceApi: () => ({ request: state.request }),
}));

import { ApiError } from "@/lib/client/api-fetch";
import { CampaignCapacityArchive } from "./campaign-capacity-archive";

const campaignId = "10000000-0000-4000-8000-000000000001";
const response = { id: campaignId, revision: 8, lifecycle: "archived" };
function props() {
  return {
    campaignId,
    identityKey: "actor/workspace/campaign",
    scopeKey: "generation1/revision7",
    disabled: false,
    action: {
      available: true,
      canArchive: true,
      reason: "ready",
      expectedRevision: 7,
      expectedIntentGeneration: 2,
    } as const,
    onArchived: vi.fn(),
    onReload: vi.fn(),
    onStatus: vi.fn(),
  };
}
beforeEach(() => {
  state.request = vi.fn().mockResolvedValue(response);
});
afterEach(() => {
  cleanup();
  vi.clearAllMocks();
});
describe("mounted archive original request (client-only)", () => {
  it("does not present unavailable original effects as releasable capacity", () => {
    const p = props();
    render(
      <CampaignCapacityArchive
        {...p}
        action={{
          available: true,
          canArchive: false,
          reason: "original_effect_unavailable",
        }}
      />,
    );
    expect(
      screen.getByRole("button", { name: "Archive local campaign" }),
    ).toHaveProperty("disabled", true);
    fireEvent.click(
      screen.getByRole("button", { name: "Archive local campaign" }),
    );
    expect(state.request).not.toHaveBeenCalled();
    expect(p.onArchived).not.toHaveBeenCalled();
  });
  it("replays unknown archive with the exact original key/CAS body after a new view", async () => {
    state.request.mockRejectedValueOnce(
      new ApiError("INTERNAL_ERROR", "Reply lost", 500),
    );
    const p = props();
    const view = render(<CampaignCapacityArchive {...p} />);
    fireEvent.click(
      screen.getByRole("button", { name: "Archive local campaign" }),
    );
    await screen.findByRole("button", { name: "Retry original archive" });
    const first = state.request.mock.calls[0]?.[1];
    expect(p.onArchived).not.toHaveBeenCalled();
    view.rerender(
      <CampaignCapacityArchive
        {...p}
        scopeKey="generation1/revision8"
        action={{ available: true, canArchive: false, reason: "archived" }}
      />,
    );
    expect(state.request).toHaveBeenCalledTimes(1);
    fireEvent.click(
      screen.getByRole("button", { name: "Retry original archive" }),
    );
    await waitFor(() => expect(p.onArchived).toHaveBeenCalledTimes(1));
    expect(state.request.mock.calls[1]?.[1]).toEqual(first);
    expect(first?.body).toBe(
      JSON.stringify({ expectedRevision: 7, expectedIntentGeneration: 2 }),
    );
  });
  it("refreshes only after explicit action on the exact definitely-uncommitted CAS marker", async () => {
    state.request.mockRejectedValueOnce(
      new ApiError("CONFLICT", "Changed", 409, {
        adsCampaignArchive: "fresh_review_required",
      }),
    );
    const p = props();
    const view = render(<CampaignCapacityArchive {...p} />);
    fireEvent.click(
      screen.getByRole("button", { name: "Archive local campaign" }),
    );
    const button = await screen.findByRole("button", {
      name: "Refresh archive review",
    });
    const first = state.request.mock.calls[0]?.[1];
    expect(state.request).toHaveBeenCalledTimes(1);
    fireEvent.click(button);
    await waitFor(() => expect(p.onReload).toHaveBeenCalledTimes(1));
    expect(state.request).toHaveBeenCalledTimes(1);
    expect(
      screen.getByRole("button", { name: "Archive local campaign" }),
    ).toHaveProperty("disabled", true);
    view.rerender(
      <CampaignCapacityArchive
        {...p}
        scopeKey="generation1/revision8"
        action={{
          available: true,
          canArchive: true,
          reason: "ready",
          expectedRevision: 8,
          expectedIntentGeneration: 3,
        }}
      />,
    );
    fireEvent.click(
      screen.getByRole("button", { name: "Archive local campaign" }),
    );
    await waitFor(() => expect(p.onArchived).toHaveBeenCalledTimes(1));
    const next = state.request.mock.calls[1]?.[1];
    expect(next?.headers).not.toEqual(first?.headers);
    expect(next?.body).toBe(
      JSON.stringify({ expectedRevision: 8, expectedIntentGeneration: 3 }),
    );
  });
  it("quarantines completion after unmount and a same-identity replacement", async () => {
    let resolve!: (value: unknown) => void;
    const pending = new Promise<unknown>((done) => {
      resolve = done;
    });
    state.request.mockReturnValueOnce(pending);
    const p = props();
    const view = render(<CampaignCapacityArchive {...p} />);
    fireEvent.click(
      screen.getByRole("button", { name: "Archive local campaign" }),
    );
    view.unmount();
    const next = props();
    render(<CampaignCapacityArchive {...next} />);
    await act(async () => {
      resolve(response);
      await pending;
    });
    expect(p.onArchived).not.toHaveBeenCalled();
    expect(next.onArchived).not.toHaveBeenCalled();
    expect(state.request).toHaveBeenCalledTimes(1);
  });
  it("quarantines a rejected view refresh after scope replacement", async () => {
    state.request.mockRejectedValueOnce(
      new ApiError("CONFLICT", "Changed", 409, {
        adsCampaignArchive: "fresh_review_required",
      }),
    );
    let reject!: (reason: unknown) => void;
    const pending = new Promise<void>((_, fail) => {
      reject = fail;
    });
    const p = props();
    p.onReload.mockReturnValueOnce(pending);
    const view = render(<CampaignCapacityArchive {...p} />);
    fireEvent.click(
      screen.getByRole("button", { name: "Archive local campaign" }),
    );
    fireEvent.click(
      await screen.findByRole("button", { name: "Refresh archive review" }),
    );
    expect(p.onReload).toHaveBeenCalledTimes(1);
    p.onStatus.mockClear();
    view.rerender(
      <CampaignCapacityArchive {...p} scopeKey="generation2/revision9" />,
    );
    await act(async () => {
      reject(new Error("late view"));
      await pending.catch(() => {});
    });
    expect(p.onStatus).not.toHaveBeenCalled();
    expect(state.request).toHaveBeenCalledTimes(1);
  });
});
