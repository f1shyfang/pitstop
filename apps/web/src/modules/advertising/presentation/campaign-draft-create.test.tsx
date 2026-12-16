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
import { CampaignDraftCreate } from "./campaign-draft-create";

const response = {
  id: "10000000-0000-4000-8000-000000000001",
  revision: 1,
  lifecycle: "draft",
};
function deferred() {
  let resolve!: (value: unknown) => void;
  const promise = new Promise<unknown>((done) => {
    resolve = done;
  });
  return { promise, resolve };
}
function props(
  identityKey = "owner-A/workspace-A",
  scopeKey = "A-generation1",
) {
  return {
    identityKey,
    scopeKey,
    disabled: false,
    onCreated: vi.fn(),
    onStatus: vi.fn(),
  };
}
function save(name = "My draft") {
  fireEvent.change(screen.getByLabelText("New campaign draft"), {
    target: { value: name },
  });
  fireEvent.click(screen.getByRole("button", { name: "Create offline draft" }));
}
beforeEach(() => {
  state.request = vi.fn().mockResolvedValue(response);
});
afterEach(() => {
  cleanup();
  vi.clearAllMocks();
});

describe("mounted local draft request identity (client-only)", () => {
  it("retries an unknown save with the exact retained body and key", async () => {
    state.request.mockRejectedValueOnce(
      new ApiError("INTERNAL_ERROR", "Response lost", 500),
    );
    const p = props();
    render(<CampaignDraftCreate {...p} />);
    save();
    await screen.findByRole("button", { name: "Retry original draft" });
    expect(state.request).toHaveBeenCalledTimes(1);
    expect(p.onCreated).not.toHaveBeenCalled();
    const first = state.request.mock.calls[0]?.[1];
    expect(screen.getByLabelText("New campaign draft")).toHaveProperty(
      "disabled",
      true,
    );
    expect(
      screen.queryByRole("button", { name: "Start a different draft" }),
    ).toBeNull();
    fireEvent.click(
      screen.getByRole("button", { name: "Retry original draft" }),
    );
    await waitFor(() => expect(p.onCreated).toHaveBeenCalledWith(response.id));
    expect(state.request.mock.calls[1]?.[1]).toEqual(first);
  });
  it("keeps malformed result diagnostics plain and preserves original request identity", async () => {
    state.request.mockResolvedValueOnce({
      id: "unverified",
      revision: -1,
      lifecycle: "draft",
    });
    const p = props();
    render(<CampaignDraftCreate {...p} />);
    save();
    await screen.findByRole("button", { name: "Retry original draft" });
    expect(p.onCreated).not.toHaveBeenCalled();
    expect(p.onStatus).toHaveBeenLastCalledWith(
      "The save response could not be verified. Retry the original draft request.",
    );
    expect(JSON.stringify(p.onStatus.mock.calls)).not.toContain("Zod");
    const first = state.request.mock.calls[0]?.[1];
    fireEvent.click(
      screen.getByRole("button", { name: "Retry original draft" }),
    );
    await waitFor(() => expect(p.onCreated).toHaveBeenCalledTimes(1));
    expect(state.request.mock.calls[1]?.[1]).toEqual(first);
  });
  it("quarantines A→B→A completion and explicitly retries the same original server identity", async () => {
    const pending = deferred();
    state.request.mockReturnValueOnce(pending.promise);
    const p = props();
    const view = render(<CampaignDraftCreate {...p} />);
    save("Original A");
    const original = state.request.mock.calls[0]?.[1];
    view.rerender(
      <CampaignDraftCreate
        {...p}
        identityKey="owner-B/workspace-B"
        scopeKey="B-generation2"
      />,
    );
    expect(screen.getByLabelText("New campaign draft")).toHaveProperty(
      "disabled",
      false,
    );
    view.rerender(<CampaignDraftCreate {...p} scopeKey="A-generation3" />);
    await act(async () => {
      pending.resolve(response);
      await pending.promise;
    });
    expect(p.onCreated).not.toHaveBeenCalled();
    expect(state.request).toHaveBeenCalledTimes(1);
    expect(screen.getByLabelText("New campaign draft")).toHaveProperty(
      "value",
      "Original A",
    );
    fireEvent.click(
      screen.getByRole("button", { name: "Retry original draft" }),
    );
    await waitFor(() => expect(p.onCreated).toHaveBeenCalledTimes(1));
    expect(state.request.mock.calls[1]?.[1]).toEqual(original);
  });
  it("quarantines request-function replacement with the same visible material identity", async () => {
    const pending = deferred();
    const old = state.request.mockReturnValueOnce(pending.promise);
    const p = props();
    const view = render(<CampaignDraftCreate {...p} />);
    save();
    const original = old.mock.calls[0]?.[1];
    state.request = vi.fn().mockResolvedValue(response);
    view.rerender(<CampaignDraftCreate {...p} />);
    await act(async () => {
      pending.resolve(response);
      await pending.promise;
    });
    expect(p.onCreated).not.toHaveBeenCalled();
    expect(state.request).not.toHaveBeenCalled();
    fireEvent.click(
      screen.getByRole("button", { name: "Retry original draft" }),
    );
    await waitFor(() => expect(p.onCreated).toHaveBeenCalledTimes(1));
    expect(state.request.mock.calls[0]?.[1]).toEqual(original);
  });
  it("does not call old parent callbacks after unmount and same-identity remount", async () => {
    const pending = deferred();
    state.request.mockReturnValueOnce(pending.promise);
    const first = props();
    const view = render(<CampaignDraftCreate {...first} />);
    save();
    view.unmount();
    const next = props();
    render(<CampaignDraftCreate {...next} />);
    await act(async () => {
      pending.resolve(response);
      await pending.promise;
    });
    expect(first.onCreated).not.toHaveBeenCalled();
    expect(next.onCreated).not.toHaveBeenCalled();
    expect(state.request).toHaveBeenCalledTimes(1);
  });
  it("permits a fresh name/key only after explicit action on the exact nonadmitted-capacity signal", async () => {
    state.request.mockRejectedValueOnce(
      new ApiError("RATE_LIMITED", "Capacity is full", 429, {
        adsCampaignCreate: "fresh_request_required",
      }),
    );
    const p = props();
    render(<CampaignDraftCreate {...p} />);
    save("Prior name");
    const button = await screen.findByRole("button", {
      name: "Start a different draft",
    });
    const first = state.request.mock.calls[0]?.[1];
    expect(state.request).toHaveBeenCalledTimes(1);
    fireEvent.click(button);
    expect(state.request).toHaveBeenCalledTimes(1);
    save("New explicit name");
    await waitFor(() => expect(p.onCreated).toHaveBeenCalledTimes(1));
    const next = state.request.mock.calls[1]?.[1];
    expect(next?.body).toBe(JSON.stringify({ name: "New explicit name" }));
    expect(next?.headers).not.toEqual(first?.headers);
  });
});
