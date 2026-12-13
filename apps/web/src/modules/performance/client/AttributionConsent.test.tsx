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
import { AttributionConsent } from "./AttributionConsent";

const fixture = vi.hoisted(() => ({
  workspace: {
    status: "ready",
    selectedWorkspace: { id: "workspace-a", role: "owner" },
    generation: 1,
  },
  request: vi.fn(),
}));
vi.mock("@/components/providers/workspace-provider", () => ({
  useWorkspace: () => fixture.workspace,
}));
vi.mock("./api", () => ({ usePerformanceRequest: () => fixture.request }));
const enabled = { enabled: true, generation: "3", changedAt: null };
const disabled = { enabled: false, generation: "4", changedAt: null };
function deferred<T>() {
  let resolve!: (value: T) => void;
  const promise = new Promise<T>((done) => {
    resolve = done;
  });
  return { promise, resolve };
}
beforeEach(() => {
  fixture.workspace = {
    status: "ready",
    selectedWorkspace: { id: "workspace-a", role: "owner" },
    generation: 1,
  };
  fixture.request.mockReset().mockResolvedValue(enabled);
});
afterEach(cleanup);

describe("workspace attribution consent control", () => {
  it.each(["pending", "blocked"] as const)(
    "shows %s erasure and blocks re-enable until an explicit refresh reports completion",
    async (purgeStatus) => {
      fixture.request
        .mockResolvedValueOnce({ ...disabled, purgeStatus })
        .mockResolvedValueOnce({ ...disabled, purgeStatus: "complete" });
      render(<AttributionConsent />);
      const enable = await screen.findByRole("button", {
        name: "Enable attribution",
      });
      await waitFor(() =>
        expect((enable as HTMLButtonElement).disabled).toBe(true),
      );
      expect(
        screen.getByText(
          purgeStatus === "pending"
            ? "Linkage erasure is pending. Attribution cannot be re-enabled yet."
            : "Linkage erasure needs attention. Attribution cannot be re-enabled yet.",
        ),
      ).toBeTruthy();
      fireEvent.click(enable);
      expect(fixture.request).toHaveBeenCalledTimes(1);
      fireEvent.click(
        screen.getByRole("button", { name: "Refresh consent status" }),
      );
      await screen.findByText("Linkage erasure is complete.");
      expect(
        (
          screen.getByRole("button", {
            name: "Enable attribution",
          }) as HTMLButtonElement
        ).disabled,
      ).toBe(false);
      expect(
        fixture.request.mock.calls.every(
          ([, init]) => !init?.method || init.method === "GET",
        ),
      ).toBe(true);
    },
  );

  it("preserves owner withdrawal while erasure is blocked without an analytics entitlement read", async () => {
    fixture.request
      .mockResolvedValueOnce({ ...enabled, purgeStatus: "blocked" })
      .mockResolvedValueOnce({ ...disabled, purgeStatus: "pending" });
    render(<AttributionConsent />);
    const disable = await screen.findByRole("button", {
      name: "Disable attribution",
    });
    await waitFor(() =>
      expect((disable as HTMLButtonElement).disabled).toBe(false),
    );
    fireEvent.click(disable);
    await screen.findByText(
      "Attribution disabled. Existing linkage will be erased.",
    );
    expect(fixture.request.mock.calls.map(([path]) => path)).toEqual([
      "/api/workspaces/:workspaceId/performance/consent",
      "/api/workspaces/:workspaceId/performance/consent",
    ]);
    expect(fixture.request.mock.calls[1][1]).toEqual({
      method: "PUT",
      body: '{"enabled":false}',
    });
  });

  it("retains the purge fence when a refresh fails and permits retry", async () => {
    fixture.request
      .mockResolvedValueOnce({ ...disabled, purgeStatus: "pending" })
      .mockRejectedValueOnce(new Error("Consent status unavailable"));
    render(<AttributionConsent />);
    await screen.findByText(/Linkage erasure is pending/);
    fireEvent.click(
      screen.getByRole("button", { name: "Refresh consent status" }),
    );
    await screen.findByText("Consent status unavailable");
    expect(
      (
        screen.getByRole("button", {
          name: "Enable attribution",
        }) as HTMLButtonElement
      ).disabled,
    ).toBe(true);
    expect(
      (
        screen.getByRole("button", {
          name: "Refresh consent status",
        }) as HTMLButtonElement
      ).disabled,
    ).toBe(false);
  });

  it("does not let a late refresh undo a newer withdrawal and pending purge", async () => {
    const oldRead = deferred<typeof enabled>();
    fixture.request
      .mockResolvedValueOnce(enabled)
      .mockReturnValueOnce(oldRead.promise)
      .mockResolvedValueOnce({ ...disabled, purgeStatus: "pending" });
    render(<AttributionConsent />);
    await screen.findByText("Enabled");
    fireEvent.click(
      screen.getByRole("button", { name: "Refresh consent status" }),
    );
    const signal = fixture.request.mock.calls[1][1].signal as AbortSignal;
    fireEvent.click(
      screen.getByRole("button", { name: "Disable attribution" }),
    );
    await screen.findByText(/Linkage erasure is pending/);
    expect(signal.aborted).toBe(true);
    await act(async () => oldRead.resolve(enabled));
    expect(screen.getByText("Disabled")).toBeTruthy();
    expect(
      (
        screen.getByRole("button", {
          name: "Enable attribution",
        }) as HTMLButtonElement
      ).disabled,
    ).toBe(true);
  });

  it("keeps older consent DTOs usable while the server remains authoritative", async () => {
    fixture.request.mockResolvedValueOnce(disabled);
    render(<AttributionConsent />);
    await screen.findByText("Disabled");
    expect(
      (
        screen.getByRole("button", {
          name: "Enable attribution",
        }) as HTMLButtonElement
      ).disabled,
    ).toBe(false);
    expect(screen.queryByText(/Linkage erasure is pending/)).toBeNull();
  });

  it("lets owners withdraw consent and shows the retained-linkage erasure notice", async () => {
    fixture.request
      .mockResolvedValueOnce(enabled)
      .mockResolvedValueOnce(disabled);
    render(<AttributionConsent />);
    fireEvent.click(
      await screen.findByRole("button", { name: "Disable attribution" }),
    );
    expect(
      await screen.findByText(
        "Attribution disabled. Existing linkage will be erased.",
      ),
    ).toBeTruthy();
    expect(fixture.request).toHaveBeenLastCalledWith(
      "/api/workspaces/:workspaceId/performance/consent",
      { method: "PUT", body: '{"enabled":false}' },
    );
  });

  it("lets members inspect consent without presenting owner mutation controls", async () => {
    fixture.workspace.selectedWorkspace.role = "member";
    render(<AttributionConsent />);
    expect(await screen.findByText("Enabled")).toBeTruthy();
    expect(
      screen.queryByRole("button", { name: "Disable attribution" }),
    ).toBeNull();
    expect(
      screen.queryByRole("button", { name: "Enable attribution" }),
    ).toBeNull();
    expect(
      screen.getByText("Workspace owners can change attribution consent."),
    ).toBeTruthy();
  });

  it("discards a previous workspace's delayed consent read", async () => {
    const first = deferred<typeof enabled>();
    const next = deferred<typeof disabled>();
    fixture.request
      .mockReturnValueOnce(first.promise)
      .mockReturnValueOnce(next.promise);
    const view = render(<AttributionConsent />);
    fixture.workspace = {
      ...fixture.workspace,
      selectedWorkspace: { id: "workspace-b", role: "owner" },
      generation: 2,
    };
    view.rerender(<AttributionConsent />);
    await act(async () => {
      first.resolve(enabled);
    });
    expect(screen.queryByText("Enabled")).toBeNull();
    expect(
      (
        screen.getByRole("button", {
          name: "Enable attribution",
        }) as HTMLButtonElement
      ).disabled,
    ).toBe(true);
    await act(async () => {
      next.resolve(disabled);
    });
    expect(
      await screen.findByRole("button", { name: "Enable attribution" }),
    ).toBeTruthy();
  });

  it("keeps the new workspace state when a previous owner's mutation finishes", async () => {
    const mutation = deferred<typeof disabled>();
    fixture.request
      .mockResolvedValueOnce(enabled)
      .mockReturnValueOnce(mutation.promise)
      .mockResolvedValueOnce(enabled);
    const view = render(<AttributionConsent />);
    fireEvent.click(
      await screen.findByRole("button", { name: "Disable attribution" }),
    );
    fixture.workspace = {
      ...fixture.workspace,
      selectedWorkspace: { id: "workspace-b", role: "owner" },
      generation: 2,
    };
    view.rerender(<AttributionConsent />);
    await screen.findByRole("button", { name: "Disable attribution" });
    await act(async () => {
      mutation.resolve(disabled);
    });
    await waitFor(() => expect(screen.getByText("Enabled")).toBeTruthy());
    expect(
      screen.queryByText(
        "Attribution disabled. Existing linkage will be erased.",
      ),
    ).toBeNull();
  });
});
