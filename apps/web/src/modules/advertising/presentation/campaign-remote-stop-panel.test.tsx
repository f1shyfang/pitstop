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
import { CampaignRemoteStopPanel } from "./campaign-remote-stop-panel";

const mocks = vi.hoisted(() => ({ request: vi.fn() }));
vi.mock("@/lib/client/api-fetch", () => ({
  useWorkspaceApi: () => ({ request: mocks.request }),
}));
const campaign = {
  id: "10000000-0000-4000-8000-000000000001",
  name: "Original remote campaign",
  revision: 4,
  intentGeneration: 3,
};
const review = {
  id: "10000000-0000-4000-8000-000000000002",
  campaignId: campaign.id,
  reviewHash: "a".repeat(64),
  remoteAccountId: "123",
  remoteCampaignId: "456",
  targetStatus: "PAUSED",
  configuredStatus: "ACTIVE",
  observedAt: "2026-11-15T00:00:00Z",
  expiresAt: "2026-11-15T00:10:00Z",
};
let notify = vi.fn(),
  onChanged = vi.fn();
const view = (scopeKey = "one", owner = true) => (
  <CampaignRemoteStopPanel
    campaign={campaign}
    owner={owner}
    scopeKey={scopeKey}
    notify={notify}
    onChanged={onChanged}
  />
);
beforeEach(() => {
  mocks.request.mockReset();
  notify = vi.fn();
  onChanged = vi.fn().mockResolvedValue(undefined);
});
afterEach(cleanup);
describe("explicit remote pause owner control", () => {
  it("needs exact review and separate consent; sends no caller target/status and does not assert stopped spend", async () => {
    mocks.request
      .mockResolvedValueOnce(review)
      .mockResolvedValueOnce({
        campaignId: campaign.id,
        recorded: true,
        remotePauseConfirmed: false,
        deliveryOrSpendStopped: false,
      });
    render(view());
    expect(screen.queryByRole("checkbox")).toBeNull();
    fireEvent.click(
      screen.getByRole("button", { name: "Review remote pause" }),
    );
    await screen.findByRole("checkbox");
    expect(JSON.parse(mocks.request.mock.calls[0][1].body)).toEqual({
      expectedRevision: 4,
      expectedIntentGeneration: 3,
    });
    expect(
      (
        screen.getByRole("button", {
          name: "Record remote pause request",
        }) as HTMLButtonElement
      ).disabled,
    ).toBe(true);
    fireEvent.click(screen.getByRole("checkbox"));
    fireEvent.click(
      screen.getByRole("button", { name: "Record remote pause request" }),
    );
    await waitFor(() => expect(onChanged).toHaveBeenCalledOnce());
    expect(JSON.parse(mocks.request.mock.calls[1][1].body)).toEqual({
      reviewId: review.id,
      reviewHash: review.reviewHash,
      requestKey: expect.any(String),
      confirmRemotePause: true,
    });
    expect(notify).toHaveBeenCalledWith(
      expect.stringContaining("not confirmed"),
    );
  });
  it("retains the identical confirmation key for deliberate retry after a lost response without auto-retrying", async () => {
    mocks.request
      .mockResolvedValueOnce(review)
      .mockRejectedValueOnce(new Error("lost"));
    render(view());
    fireEvent.click(
      screen.getByRole("button", { name: "Review remote pause" }),
    );
    await screen.findByRole("checkbox");
    fireEvent.click(screen.getByRole("checkbox"));
    fireEvent.click(
      screen.getByRole("button", { name: "Record remote pause request" }),
    );
    await waitFor(() => expect(notify).toHaveBeenCalled());
    expect(mocks.request).toHaveBeenCalledTimes(2);
    mocks.request.mockResolvedValueOnce({
      campaignId: campaign.id,
      recorded: true,
      remotePauseConfirmed: false,
      deliveryOrSpendStopped: false,
    });
    fireEvent.click(
      screen.getByRole("button", { name: "Record remote pause request" }),
    );
    await waitFor(() => expect(onChanged).toHaveBeenCalledOnce());
    expect(mocks.request.mock.calls[1][1].body).toBe(
      mocks.request.mock.calls[2][1].body,
    );
  });
  it("ignores late cross-workspace evidence and exposes no member command", async () => {
    let resolve!: (value: unknown) => void;
    mocks.request.mockImplementation(
      () =>
        new Promise((r) => {
          resolve = r;
        }),
    );
    const mounted = render(view());
    fireEvent.click(
      screen.getByRole("button", { name: "Review remote pause" }),
    );
    mounted.rerender(view("two"));
    await act(async () => {
      resolve(review);
      await Promise.resolve();
    });
    expect(screen.queryByRole("checkbox")).toBeNull();
    expect(notify).not.toHaveBeenCalled();
    mounted.rerender(view("two", false));
    expect(screen.queryByRole("button")).toBeNull();
  });
  it("makes explicit GET-only reconciliation and keeps unknown originals unconfirmed", async () => {
    mocks.request.mockResolvedValue({
      busy: false,
      status: {
        campaignId: campaign.id,
        remotePauseConfirmed: false,
        originalDispatchesQuiescent: false,
      },
    });
    render(view());
    fireEvent.click(
      screen.getByRole("button", { name: "Read Meta status only" }),
    );
    await screen.findByRole("status");
    expect(mocks.request.mock.calls[0][0]).toMatch(/\/reconcile$/);
    expect(mocks.request.mock.calls[0][1]).toEqual({
      method: "POST",
      body: "{}",
    });
    expect(screen.getByText("Remote pause remains unconfirmed.")).toBeTruthy();
    expect(
      screen.getByText(/Original requests remain unresolved/),
    ).toBeTruthy();
  });
});
