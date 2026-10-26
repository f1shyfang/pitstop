// @vitest-environment jsdom

import { act, cleanup, render, screen, waitFor } from "@testing-library/react";
import { StrictMode } from "react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { useWorkspaceApi } from "@/lib/client/api-fetch";
import { createEmptyProfile } from "../domain/model";
import { BrandProductsClient } from "./brand-client";

const workspaceContext = vi.hoisted(() => ({ current: vi.fn() }));

vi.mock("@/components/providers/workspace-provider", () => ({
  useWorkspace: () => workspaceContext.current(),
}));

vi.mock("../../../components/fastlane/app", async () => {
  const React = await import("react");
  return {
    InfoRow: ({ children }: { children: React.ReactNode }) =>
      React.createElement("div", null, children),
  };
});

vi.mock("../../../components/fastlane/data", () => ({ brandFields: [] }));

vi.mock("../../../components/fastlane/ui", async () => {
  const React = await import("react");
  return {
    Button: ({
      children,
      onClick,
      disabled,
      className,
    }: {
      children: React.ReactNode;
      onClick?: () => void;
      disabled?: boolean;
      className?: string;
    }) =>
      React.createElement("button", { onClick, disabled, className }, children),
    Icon: () => null,
    Modal: ({
      children,
      open,
    }: {
      children: React.ReactNode;
      open: boolean;
    }) => (open ? React.createElement("div", null, children) : null),
    Pills: () => null,
  };
});

type WorkspaceContext = {
  actor: { id: string } | null;
  generation: number;
  selectedWorkspace: { id: string } | null;
  status: "loading" | "ready" | "signed_out" | "error";
  current: () => WorkspaceContext;
  clear: ReturnType<typeof vi.fn>;
  refresh: ReturnType<typeof vi.fn>;
};

type PendingFetch = {
  path: string;
  signal: AbortSignal | null;
  resolve(response: Response): void;
};

let activeWorkspace: WorkspaceContext;

function makeWorkspace(
  overrides: Partial<WorkspaceContext> = {},
): WorkspaceContext {
  return {
    actor: { id: "actor-a" },
    generation: 1,
    selectedWorkspace: { id: "workspace-a" },
    status: "ready",
    current: () => activeWorkspace,
    clear: vi.fn(),
    refresh: vi.fn(),
    ...overrides,
  };
}

function jsonResponse(data: unknown, status = 200) {
  const body =
    status >= 400
      ? {
          error: {
            code: status === 401 ? "UNAUTHENTICATED" : "INTERNAL_ERROR",
            message:
              status === 500 ? "Current profile failed." : "Request failed.",
          },
        }
      : { data };
  return new Response(JSON.stringify(body), {
    status,
    headers: { "content-type": "application/json" },
  });
}

function mockFetch() {
  const pending: PendingFetch[] = [];
  vi.stubGlobal(
    "fetch",
    vi.fn(
      (input: RequestInfo | URL, init?: RequestInit) =>
        new Promise<Response>((resolve) => {
          pending.push({
            path: String(input),
            signal: init?.signal ?? null,
            resolve,
          });
        }),
    ),
  );
  return pending;
}

function BrandHost({
  workspaceId = "workspace-a",
  generation = 1,
}: {
  workspaceId?: string;
  generation?: number;
}) {
  const { request } = useWorkspaceApi();
  return (
    <BrandProductsClient
      workspace={{
        status: activeWorkspace.status,
        id: workspaceId,
        generation,
      }}
      request={request}
      notify={vi.fn()}
    />
  );
}

function resolveWorkspaceLoad(
  pending: PendingFetch[],
  workspaceId: string,
  attemptIndex: number,
  profileStatus = 200,
) {
  const profileRequests = pending.filter((entry) =>
    entry.path.endsWith("/profile"),
  );
  const contextRequests = pending.filter((entry) =>
    entry.path.endsWith("/context"),
  );
  const profileRequest = profileRequests[attemptIndex];
  const contextRequest = contextRequests[attemptIndex];
  if (!profileRequest || !contextRequest)
    throw new Error(
      `Missing profile/context request pair at attempt ${attemptIndex}.`,
    );
  profileRequest.resolve(
    jsonResponse(createEmptyProfile(workspaceId), profileStatus),
  );
  contextRequest.resolve(
    jsonResponse({
      revision: 0,
      timezone: "UTC",
      timezoneSource: "utc-fallback",
      promotion: null,
      pronunciation: { confirmed: false },
      media: [],
      mediaAvailable: true,
      mediaNextCursor: null,
    }),
  );
}

beforeEach(() => {
  activeWorkspace = makeWorkspace();
  workspaceContext.current.mockImplementation(() => activeWorkspace);
});

afterEach(() => {
  cleanup();
  vi.unstubAllGlobals();
});

describe("Brand products profile load ownership", () => {
  it("keeps the successful Strict Mode replay load clear of the abandoned attempt's error", async () => {
    const pending = mockFetch();
    const view = render(
      <StrictMode>
        <BrandHost />
      </StrictMode>,
    );

    await waitFor(() => expect(pending).toHaveLength(4));
    const profiles = pending.filter((entry) => entry.path.endsWith("/profile"));
    expect(profiles).toHaveLength(2);
    expect(profiles[0].signal?.aborted).toBe(true);
    expect(profiles[1].signal?.aborted).toBe(false);

    await act(async () => resolveWorkspaceLoad(pending, "workspace-a", 1));
    await screen.findByRole("heading", { name: "Products" });
    expect(screen.queryByText("Loading your products…")).toBeNull();

    await act(async () => resolveWorkspaceLoad(pending, "workspace-a", 0, 500));
    await waitFor(() => expect(screen.queryByRole("alert")).toBeNull());
    expect(view.container.textContent).not.toContain("Current profile failed.");
  });

  it("keeps loading while an abandoned same-key attempt fails before the current one", async () => {
    const pending = mockFetch();
    render(
      <StrictMode>
        <BrandHost />
      </StrictMode>,
    );
    await waitFor(() => expect(pending).toHaveLength(4));

    await act(async () => resolveWorkspaceLoad(pending, "workspace-a", 0, 500));

    expect(screen.getByRole("status").textContent).toContain(
      "Loading your products",
    );
    expect(screen.queryByRole("alert")).toBeNull();
    await act(async () => resolveWorkspaceLoad(pending, "workspace-a", 1));
    await screen.findByRole("heading", { name: "Products" });
    expect(screen.queryByRole("alert")).toBeNull();
  });

  it("keeps a current profile failure visible with a retry action", async () => {
    const pending = mockFetch();
    render(<BrandHost />);
    await waitFor(() => expect(pending).toHaveLength(2));

    await act(async () => resolveWorkspaceLoad(pending, "workspace-a", 0, 500));

    expect((await screen.findByRole("alert")).textContent).toContain(
      "Current profile failed.",
    );
    expect(screen.getByRole("button", { name: "Try again" })).toBeTruthy();
  });

  it("ignores an old workspace load that settles after the new workspace succeeds", async () => {
    const pending = mockFetch();
    const view = render(<BrandHost />);
    await waitFor(() => expect(pending).toHaveLength(2));
    const oldSignals = pending.map((entry) => entry.signal);

    activeWorkspace = makeWorkspace({
      actor: { id: "actor-b" },
      generation: 2,
      selectedWorkspace: { id: "workspace-b" },
    });
    view.rerender(<BrandHost workspaceId="workspace-b" generation={2} />);
    await waitFor(() => expect(pending).toHaveLength(4));
    expect(oldSignals.every((signal) => signal?.aborted)).toBe(true);

    await act(async () => resolveWorkspaceLoad(pending, "workspace-b", 1));
    await screen.findByRole("heading", { name: "Products" });
    await act(async () => resolveWorkspaceLoad(pending, "workspace-a", 0, 500));

    await waitFor(() => expect(screen.queryByRole("alert")).toBeNull());
    expect(screen.queryByText("Current profile failed.")).toBeNull();
    expect(activeWorkspace.clear).not.toHaveBeenCalled();
    expect(activeWorkspace.refresh).not.toHaveBeenCalled();
  });

  it("aborts the active Brand profile requests when the client unmounts", async () => {
    const pending = mockFetch();
    const view = render(<BrandHost />);
    await waitFor(() => expect(pending).toHaveLength(2));

    view.unmount();

    expect(pending.every((entry) => entry.signal?.aborted)).toBe(true);
  });
});
