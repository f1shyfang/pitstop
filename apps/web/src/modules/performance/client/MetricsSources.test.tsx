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
import { MetricsSources } from "./MetricsSources";

const fixture = vi.hoisted(() => ({
  workspace: {
    status: "ready",
    selectedWorkspace: { id: "a", role: "owner" },
    generation: 1,
  },
  request: vi.fn(),
}));
vi.mock("@/components/providers/workspace-provider", () => ({
  useWorkspace: () => fixture.workspace,
}));
vi.mock("./api", () => ({ usePerformanceRequest: () => fixture.request }));
const source = {
  source_id: "source-one",
  provider: "youtube",
  state: "active",
  configuration_revision: 1,
  configured: true,
};
const option = {
  accountId: "account-one",
  provider: "youtube",
  label: "My channel",
  state: "connected",
};
beforeEach(() => {
  fixture.workspace = {
    status: "ready",
    selectedWorkspace: { id: "a", role: "owner" },
    generation: 1,
  };
  fixture.request
    .mockReset()
    .mockImplementation(async (path: string) =>
      path.includes("source-options")
        ? { items: [option], nextCursor: null }
        : { items: [source], nextCursor: null },
    );
});
afterEach(cleanup);
function pending<T>() {
  let resolve!: (value: T) => void;
  const promise = new Promise<T>((done) => {
    resolve = done;
  });
  return { resolve, promise };
}
describe("configured Analytics account controls", () => {
  it("submits only the real account selector and an idempotency key", async () => {
    render(<MetricsSources />);
    await screen.findByRole("option", { name: "My channel · connected" });
    fireEvent.change(screen.getByLabelText("Connected account"), {
      target: { value: option.accountId },
    });
    fireEvent.click(
      screen.getByRole("button", { name: "Configure Analytics" }),
    );
    await waitFor(() =>
      expect(fixture.request).toHaveBeenCalledWith(
        "/api/workspaces/:workspaceId/performance/sources",
        expect.objectContaining({
          method: "POST",
          body: JSON.stringify({
            provider: "youtube",
            upstreamAccountId: option.accountId,
          }),
          headers: { "Idempotency-Key": expect.any(String) },
        }),
      ),
    );
  });
  it("allows actual owner to disable using the rendered revision", async () => {
    render(<MetricsSources />);
    fireEvent.click(
      await screen.findByRole("button", { name: "Disable source" }),
    );
    await waitFor(() =>
      expect(fixture.request).toHaveBeenCalledWith(
        "/api/workspaces/:workspaceId/performance/sources/source-one/configuration",
        expect.objectContaining({
          method: "PUT",
          body: JSON.stringify({
            state: "disabled",
            expectedCurrentRevision: 1,
          }),
        }),
      ),
    );
  });
  it("members inspect source status without account choices or mutation controls", async () => {
    fixture.workspace.selectedWorkspace.role = "member";
    render(<MetricsSources />);
    await screen.findByText(/youtube.*active/);
    expect(screen.queryByRole("button")).toBeNull();
    expect(fixture.request).not.toHaveBeenCalledWith(
      expect.stringContaining("source-options"),
      expect.anything(),
    );
  });
  it("explicitly refreshes Meta metadata even when Advertising write setup is unavailable", async () => {
    fixture.request.mockImplementation(async (path: string) =>
      path.includes("source-options")
        ? {
            items: path.includes("provider=meta")
              ? [
                  {
                    ...option,
                    provider: "meta",
                    state: "unavailable",
                    label: "Read-only ad account",
                  },
                ]
              : [option],
            nextCursor: null,
          }
        : { items: [source], nextCursor: null },
    );
    render(<MetricsSources />);
    fireEvent.change(screen.getByLabelText("Provider"), {
      target: { value: "meta" },
    });
    await screen.findByRole("option", {
      name: "Read-only ad account · unavailable",
    });
    fireEvent.change(screen.getByLabelText("Connected account"), {
      target: { value: option.accountId },
    });
    fireEvent.click(
      screen.getByRole("button", { name: "Refresh Meta account metadata" }),
    );
    await waitFor(() =>
      expect(fixture.request).toHaveBeenCalledWith(
        "/api/advertising/:workspaceId/accounts/account-one/metrics-metadata",
        { method: "POST", body: "{}" },
      ),
    );
  });
  it("drops delayed provider choices and previous workspace source data", async () => {
    const old = pending<{ items: (typeof option)[]; nextCursor: null }>();
    fixture.request.mockImplementation(async (path: string) =>
      path.includes("provider=youtube")
        ? old.promise
        : path.includes("source-options")
          ? { items: [], nextCursor: null }
          : { items: [], nextCursor: null },
    );
    const view = render(<MetricsSources />);
    fireEvent.change(screen.getByLabelText("Provider"), {
      target: { value: "meta" },
    });
    await act(async () => old.resolve({ items: [option], nextCursor: null }));
    expect(
      screen.queryByRole("option", { name: "My channel · connected" }),
    ).toBeNull();
    const delayed = pending<{ items: (typeof source)[]; nextCursor: null }>();
    fixture.request.mockImplementation(async (path: string) =>
      path.endsWith("/sources")
        ? delayed.promise
        : { items: [], nextCursor: null },
    );
    fixture.workspace = {
      ...fixture.workspace,
      generation: 2,
      selectedWorkspace: { id: "b", role: "member" },
    };
    view.rerender(<MetricsSources />);
    fixture.workspace = {
      ...fixture.workspace,
      generation: 3,
      selectedWorkspace: { id: "c", role: "member" },
    };
    fixture.request.mockResolvedValue({ items: [], nextCursor: null });
    view.rerender(<MetricsSources />);
    await act(async () =>
      delayed.resolve({ items: [source], nextCursor: null }),
    );
    expect(screen.queryByText(/youtube.*active/)).toBeNull();
  });
  it("loads the next bounded source page without dropping existing source controls", async () => {
    fixture.workspace.selectedWorkspace.role = "member";
    const cursor = "00000000-0000-4000-8000-000000000001";
    fixture.request.mockImplementation(async (path: string) =>
      path.includes("?cursor=")
        ? {
            items: [
              {
                ...source,
                source_id: "source-two",
                provider: "meta",
                state: "disabled",
              },
            ],
            nextCursor: null,
          }
        : { items: [source], nextCursor: cursor },
    );
    render(<MetricsSources />);
    fireEvent.click(
      await screen.findByRole("button", { name: "More sources" }),
    );
    await screen.findByText(/meta.*disabled/);
    expect(screen.getByText(/youtube.*active/)).toBeTruthy();
    expect(screen.queryByRole("button", { name: "More sources" })).toBeNull();
  });
});
