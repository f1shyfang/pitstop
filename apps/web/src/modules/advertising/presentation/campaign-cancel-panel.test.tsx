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
import { CampaignCancelPanel } from "./campaign-cancel-panel";

const mocks = vi.hoisted(() => ({ request: vi.fn() }));
vi.mock("@/lib/client/api-fetch", () => ({
  useWorkspaceApi: () => ({ request: mocks.request }),
}));
const campaign = {
  id: "10000000-0000-4000-8000-000000000001",
  name: "Prepared campaign",
  revision: 1,
  intentGeneration: 1,
  cancellationState: "none",
  remoteStopRequired: false,
};
const result = {
  cancellationId: "decision",
  campaignId: campaign.id,
  revision: 2,
  intentGeneration: 2,
  cancellationState: "local_cancelled",
  remoteStop: "required",
  remotePaused: false,
  cancelledAt: "2026-11-15T00:00:00Z",
  replayed: false,
};
let notify = vi.fn(),
  onChanged = vi.fn();
function view(
  scopeKey = "workspace-a",
  override: Partial<typeof campaign> = {},
  owner = true,
) {
  return (
    <CampaignCancelPanel
      campaign={{ ...campaign, ...override }}
      owner={owner}
      scopeKey={scopeKey}
      notify={notify}
      onChanged={onChanged}
    />
  );
}
async function submit() {
  fireEvent.click(screen.getByRole("checkbox"));
  fireEvent.click(screen.getByRole("button", { name: "Cancel local work" }));
}
beforeEach(() => {
  mocks.request.mockReset();
  notify = vi.fn();
  onChanged = vi.fn().mockResolvedValue(undefined);
});
afterEach(cleanup);
describe("explicit owner local cancellation control", () => {
  it("requires acknowledgement and sends only exact revision/generation and a stable request key", async () => {
    mocks.request.mockResolvedValue(result);
    render(view());
    expect(
      (
        screen.getByRole("button", {
          name: "Cancel local work",
        }) as HTMLButtonElement
      ).disabled,
    ).toBe(true);
    await submit();
    await waitFor(() => expect(onChanged).toHaveBeenCalledOnce());
    const [url, options] = mocks.request.mock.calls[0];
    expect(url).toBe(
      `/api/advertising/:workspaceId/campaigns/${campaign.id}/cancel`,
    );
    expect(options.method).toBe("POST");
    expect(JSON.parse(options.body)).toEqual({
      expectedRevision: 1,
      expectedIntentGeneration: 1,
      requestKey: expect.any(String),
    });
    expect(notify).toHaveBeenCalledWith(
      "Local cancellation recorded. Remote stop is still required.",
    );
  });
  it("keeps an uncertain command key for deliberate exact retry without automatic mutation", async () => {
    mocks.request
      .mockRejectedValueOnce(new Error("lost_response"))
      .mockResolvedValueOnce(result);
    render(view());
    await submit();
    await waitFor(() =>
      expect(notify).toHaveBeenCalledWith(expect.stringContaining("uncertain")),
    );
    expect(mocks.request).toHaveBeenCalledOnce();
    await waitFor(() =>
      expect(
        (
          screen.getByRole("button", {
            name: "Cancel local work",
          }) as HTMLButtonElement
        ).disabled,
      ).toBe(false),
    );
    fireEvent.click(screen.getByRole("button", { name: "Cancel local work" }));
    await waitFor(() => expect(mocks.request).toHaveBeenCalledTimes(2));
    expect(mocks.request.mock.calls[0][1].body).toBe(
      mocks.request.mock.calls[1][1].body,
    );
  });
  it("ignores a late response after workspace switch or unmount", async () => {
    let resolve: (value: unknown) => void = () => {};
    mocks.request.mockImplementation(
      () =>
        new Promise((r) => {
          resolve = r;
        }),
    );
    const mounted = render(view());
    await submit();
    mounted.unmount();
    render(view("workspace-b"));
    await act(async () => {
      resolve(result);
      await Promise.resolve();
    });
    expect(notify).not.toHaveBeenCalled();
    expect(onChanged).not.toHaveBeenCalled();
  });
  it("shows remote stop as required after cancellation without a PAUSED or stopped-spend claim", () => {
    render(
      view("a", {
        revision: 2,
        intentGeneration: 2,
        cancellationState: "local_cancelled",
        remoteStopRequired: true,
      }),
    );
    expect(screen.getByText(/Remote stop required/).textContent).toContain(
      "does not confirm Meta is paused or spending has stopped",
    );
    expect(
      screen.queryByRole("button", { name: "Cancel local work" }),
    ).toBeNull();
  });
  it("does not expose cancellation action to a member or invent missing generation metadata", () => {
    const mounted = render(view("a", {}, false));
    expect(screen.queryByRole("checkbox")).toBeNull();
    mounted.unmount();
    render(view("a", { intentGeneration: undefined }));
    expect(screen.queryByRole("button")).toBeNull();
    expect(mocks.request).not.toHaveBeenCalled();
  });
  it("rejects an unexpected remote-success response instead of displaying cancellation completion", async () => {
    mocks.request.mockResolvedValue({ ...result, remotePaused: true });
    render(view());
    await submit();
    await waitFor(() =>
      expect(notify).toHaveBeenCalledWith(expect.stringContaining("uncertain")),
    );
    expect(notify).not.toHaveBeenCalledWith("Local cancellation recorded.");
  });
});
