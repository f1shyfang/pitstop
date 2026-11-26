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
    expect(screen.queryByRole("button")).toBeNull();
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
    expect((screen.getByRole("button") as HTMLButtonElement).disabled).toBe(
      true,
    );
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
