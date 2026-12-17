// @vitest-environment jsdom

import {
  act,
  cleanup,
  fireEvent,
  render,
  screen,
  waitFor,
} from "@testing-library/react";
import * as React from "react";
import { afterEach, describe, expect, it, vi } from "vitest";
import type { PilotConnectionOpeningSummary } from "@/modules/billing/application/pilot-publishing-connection-contract";
import { ExistingAccountSetup } from "./existing-account-setup";

type WorkspaceFixture = {
  status: string;
  actor: { id: string } | null;
  selectedWorkspace: { id: string; role: "owner" | "member" } | null;
  generation: number;
  refresh: () => void;
  current: () => WorkspaceFixture;
};

const fixture = vi.hoisted(() => {
  let authoritative: WorkspaceFixture;
  const ready: WorkspaceFixture = {
    status: "ready",
    actor: { id: "actor-1" },
    selectedWorkspace: { id: "workspace-1", role: "owner" },
    generation: 1,
    refresh: vi.fn(),
    current: () => authoritative,
  };
  authoritative = ready;
  return {
    renderState: ready,
    authoritative: () => authoritative,
    setAuthoritative: (value: WorkspaceFixture) => {
      authoritative = value;
    },
    requests: [] as Array<{ path: string; options?: RequestInit }>,
    request: vi.fn(
      async (_path: string, _options?: RequestInit): Promise<unknown> => [],
    ),
    boundaryRequest: vi.fn(async (path: string, options?: RequestInit) => {
      fixture.requests.push({ path, options });
      if (path.endsWith("/connection-capacity"))
        return {
          state: "verified",
          snapshotSequence: "1",
          used: "0",
          held: "0",
          knownUsedLowerBound: "0",
          knownHeldLowerBound: "0",
          reason: null,
        } satisfies PilotConnectionOpeningSummary;
      if (path.endsWith("/connection-flows"))
        return { items: [], nextCursor: null };
      const result = await fixture.request(path, options);
      return path.endsWith("/accounts") && Array.isArray(result)
        ? { items: result, nextCursor: null }
        : result;
    }),
  };
});

vi.mock("@/components/providers/workspace-provider", () => ({
  useWorkspace: () => fixture.renderState,
}));
vi.mock("@/lib/client/api-fetch", () => ({
  useWorkspaceApi: () => ({ request: fixture.boundaryRequest }),
}));
vi.mock("next/link", () => ({
  default: ({
    href,
    children,
    ...props
  }: React.AnchorHTMLAttributes<HTMLAnchorElement>) =>
    React.createElement("a", { href, ...props }, children),
}));

function state(
  actorId = "actor-1",
  workspaceId = "workspace-1",
  generation = 1,
): WorkspaceFixture {
  return {
    status: "ready",
    actor: { id: actorId },
    selectedWorkspace: { id: workspaceId, role: "owner" },
    generation,
    refresh: vi.fn(),
    current: () => fixture.authoritative(),
  };
}

function deferred<T>() {
  let resolve!: (value: T) => void;
  let reject!: (reason?: unknown) => void;
  const promise = new Promise<T>((yes, no) => {
    resolve = yes;
    reject = no;
  });
  return { promise, resolve, reject };
}

afterEach(() => {
  cleanup();
  const fresh = state();
  fixture.renderState = fresh;
  fixture.setAuthoritative(fresh);
  fixture.requests = [];
  fixture.request.mockReset().mockResolvedValue([]);
  fixture.boundaryRequest.mockClear();
  window.history.replaceState({}, "", "/settings/account-setup");
  vi.clearAllMocks();
});

describe("existing-account setup and real ConnectionsClient boundary", () => {
  it.each([
    ["loading", null, null],
    ["signed_out", null, null],
    ["error", null, null],
    ["ready", { id: "actor-1" }, null],
  ])(
    "does not request Publishing while scope is %s",
    async (status, actor, selectedWorkspace) => {
      fixture.renderState = {
        ...state(),
        status,
        actor,
        selectedWorkspace,
      };
      fixture.setAuthoritative(fixture.renderState);
      render(<ExistingAccountSetup notify={vi.fn()} />);
      expect(fixture.requests).toHaveLength(0);
      if (status === "loading") expect(screen.getByRole("status")).toBeTruthy();
      if (status === "signed_out")
        expect(screen.getByRole("link", { name: "Sign in" })).toBeTruthy();
      if (status === "error") expect(screen.getByRole("alert")).toBeTruthy();
      if (status === "ready")
        expect(
          screen.getByRole("link", { name: "Open workspaces" }),
        ).toBeTruthy();
    },
  );

  it("keeps the notification callback stable across same-scope parent rerenders", async () => {
    const notify1 = vi.fn();
    const notify2 = vi.fn();
    fixture.request.mockImplementation(async (path: string) => {
      if (path.includes("/connections/"))
        throw new Error("provider setup unavailable");
      return [];
    });
    const view = render(<ExistingAccountSetup notify={notify1} />);
    await screen.findByText(
      "No social accounts connected to this workspace yet.",
    );
    expect(
      fixture.requests.filter(({ path }) => path.endsWith("/accounts")),
    ).toHaveLength(1);

    view.rerender(<ExistingAccountSetup notify={notify2} />);
    expect(
      fixture.requests.filter(({ path }) => path.endsWith("/accounts")),
    ).toHaveLength(1);
    fireEvent.click(screen.getAllByRole("button", { name: "Connect" })[0]);
    await waitFor(() =>
      expect(notify2).toHaveBeenCalledWith(
        expect.stringContaining("workspace access"),
      ),
    );
    expect(notify1).not.toHaveBeenCalled();
    expect(
      fixture.requests.some(({ path }) =>
        /provisioning|supplier|offers|orders|checkout|billing/i.test(path),
      ),
    ).toBe(false);
  });

  it("keeps member account reads available without owner-only recovery or connection commands", async () => {
    fixture.renderState = {
      ...state(),
      selectedWorkspace: { id: "workspace-1", role: "member" },
    };
    fixture.setAuthoritative(fixture.renderState);
    render(<ExistingAccountSetup notify={vi.fn()} />);
    await screen.findByText(
      "No social accounts connected to this workspace yet.",
    );
    for (const button of screen.getAllByRole("button", { name: "Connect" })) {
      expect((button as HTMLButtonElement).disabled).toBe(true);
      fireEvent.click(button);
    }
    expect(fixture.requests.map(({ path }) => path)).toEqual([
      "/api/publishing/workspaces/:workspaceId/accounts",
    ]);
  });

  it("deduplicates account and OAuth candidate reads when notify changes in the same flow scope", async () => {
    window.history.replaceState(
      {},
      "",
      "/settings/account-setup?publishingFlow=10000000-0000-4000-8000-000000000001",
    );
    fixture.request.mockImplementation(async (path: string) => {
      if (path.includes("/oauth/"))
        return {
          flowId: "10000000-0000-4000-8000-000000000001",
          revision: "2",
          provider: "tiktok",
          expiresAt: new Date(Date.now() + 300000).toISOString(),
          candidates: [
            {
              providerSubject: "subject-1",
              displayName: "Owned account",
              handle: "@owned",
              capabilities: {},
            },
          ],
        };
      return [];
    });
    const view = render(<ExistingAccountSetup notify={vi.fn()} />);
    await screen.findByRole("heading", { name: "Choose an account" });
    view.rerender(<ExistingAccountSetup notify={vi.fn()} />);
    expect(
      fixture.requests.filter(({ path }) => path.endsWith("/accounts")),
    ).toHaveLength(1);
    expect(
      fixture.requests.filter(({ path }) => path.includes("/oauth/")),
    ).toHaveLength(1);
  });

  it("fences pending old-scope OAuth failure notifications against authoritative current() before rerender", async () => {
    window.history.replaceState(
      {},
      "",
      "/settings/account-setup?publishingFlow=10000000-0000-4000-8000-000000000002",
    );
    const oldCandidates = deferred<{
      flowId: string;
      revision: string;
      provider: string;
      expiresAt: string;
      candidates: Array<{
        providerSubject: string;
        displayName: string;
        handle: string | null;
        capabilities: Record<string, boolean>;
      }>;
    }>();
    fixture.request.mockImplementation((path: string) =>
      path.includes("/oauth/") ? oldCandidates.promise : Promise.resolve([]),
    );
    const notify = vi.fn();
    render(<ExistingAccountSetup notify={notify} />);
    await screen.findByText("Loading account choices…");
    await waitFor(() =>
      expect(
        fixture.requests.some(({ path }) =>
          path.endsWith("/10000000-0000-4000-8000-000000000002"),
        ),
      ).toBe(true),
    );

    fixture.setAuthoritative(state("actor-2", "workspace-2", 2));
    await act(async () => {
      oldCandidates.reject(new Error("old scope expired"));
      await oldCandidates.promise.catch(() => undefined);
    });
    expect(notify).not.toHaveBeenCalled();
  });

  it("fences a pending old-scope OAuth success notification before React rerenders", async () => {
    window.history.replaceState(
      {},
      "",
      "/settings/account-setup?publishingFlow=10000000-0000-4000-8000-000000000002",
    );
    const oldSelection = deferred<unknown>();
    fixture.request.mockImplementation(async (path: string) => {
      if (path.endsWith("/select")) return oldSelection.promise;
      if (path.includes("/oauth/"))
        return {
          flowId: "10000000-0000-4000-8000-000000000002",
          revision: "2",
          provider: "tiktok",
          expiresAt: new Date(Date.now() + 300000).toISOString(),
          candidates: [
            {
              providerSubject: "old-subject",
              displayName: "Old candidate",
              handle: null,
              capabilities: {},
            },
          ],
        };
      return [];
    });
    const notify = vi.fn();
    render(<ExistingAccountSetup notify={notify} />);
    await screen.findByRole("heading", { name: "Choose an account" });
    fireEvent.click(
      screen.getByRole("button", { name: "Connect selected account" }),
    );
    await waitFor(() =>
      expect(
        fixture.requests.some(({ path }) => path.endsWith("/select")),
      ).toBe(true),
    );

    fixture.setAuthoritative(state("actor-2", "workspace-2", 2));
    await act(async () => {
      oldSelection.resolve({});
      await oldSelection.promise;
    });
    expect(notify).not.toHaveBeenCalled();
  });

  it("ignores old account and candidate successes after remount and keeps the new scope loading", async () => {
    window.history.replaceState(
      {},
      "",
      "/settings/account-setup?publishingFlow=10000000-0000-4000-8000-000000000001",
    );
    const oldAccounts = deferred<unknown[]>();
    const newAccounts = deferred<unknown[]>();
    const oldCandidates = deferred<{
      flowId: string;
      revision: string;
      provider: string;
      expiresAt: string;
      candidates: Array<{
        providerSubject: string;
        displayName: string;
        handle: string | null;
        capabilities: Record<string, boolean>;
      }>;
    }>();
    const newCandidates = deferred<{
      flowId: string;
      revision: string;
      provider: string;
      expiresAt: string;
      candidates: Array<{
        providerSubject: string;
        displayName: string;
        handle: string | null;
        capabilities: Record<string, boolean>;
      }>;
    }>();
    let accountReads = 0;
    let candidateReads = 0;
    fixture.request.mockImplementation((path: string) => {
      if (path.endsWith("/accounts"))
        return ++accountReads === 1 ? oldAccounts.promise : newAccounts.promise;
      if (path.includes("/oauth/"))
        return ++candidateReads === 1
          ? oldCandidates.promise
          : newCandidates.promise;
      return Promise.resolve([]);
    });
    const view = render(<ExistingAccountSetup notify={vi.fn()} />);
    await screen.findByText("Loading account choices…");
    const next = state("actor-2", "workspace-2", 2);
    fixture.renderState = next;
    fixture.setAuthoritative(next);
    view.rerender(<ExistingAccountSetup notify={vi.fn()} />);
    await waitFor(() => {
      expect(accountReads).toBe(2);
      expect(candidateReads).toBe(2);
    });

    await act(async () => {
      oldAccounts.resolve([
        {
          id: "old-account",
          revision: "7",
          provider: "tiktok",
          displayName: "Old scope account",
          handle: null,
          status: "connected",
          grantedScopes: [],
          capabilities: [],
        },
      ]);
      oldCandidates.resolve({
        flowId: "10000000-0000-4000-8000-000000000001",
        revision: "2",
        provider: "tiktok",
        expiresAt: new Date(Date.now() + 300000).toISOString(),
        candidates: [
          {
            providerSubject: "old-subject",
            displayName: "Old scope candidate",
            handle: null,
            capabilities: {},
          },
        ],
      });
      await Promise.all([oldAccounts.promise, oldCandidates.promise]);
    });
    expect(screen.queryByText(/Old scope account/)).toBeNull();
    expect(screen.queryByText(/Old scope candidate/)).toBeNull();
    expect(screen.getByText("Loading connected accounts…")).toBeTruthy();
    expect(screen.getByText("Loading account choices…")).toBeTruthy();

    await act(async () => {
      newAccounts.resolve([]);
      newCandidates.resolve({
        flowId: "10000000-0000-4000-8000-000000000001",
        revision: "2",
        provider: "tiktok",
        expiresAt: new Date(Date.now() + 300000).toISOString(),
        candidates: [
          {
            providerSubject: "new-subject",
            displayName: "New scope candidate",
            handle: null,
            capabilities: {},
          },
        ],
      });
      await Promise.all([newAccounts.promise, newCandidates.promise]);
    });
    expect(await screen.findByText("New scope candidate")).toBeTruthy();
    expect(screen.queryByText(/Old scope/)).toBeNull();
    expect(screen.queryByText("Loading account choices…")).toBeNull();
  });

  it("shows failed account reads and retries through the Publishing boundary", async () => {
    fixture.request
      .mockRejectedValueOnce(new Error("Publishing access denied"))
      .mockResolvedValueOnce([]);
    render(<ExistingAccountSetup notify={vi.fn()} />);
    expect(await screen.findByRole("alert")).toBeTruthy();
    fireEvent.click(screen.getByRole("button", { name: "Retry" }));
    await screen.findByText(
      "No social accounts connected to this workspace yet.",
    );
    expect(
      fixture.requests.filter(({ path }) => path.endsWith("/accounts")),
    ).toHaveLength(2);
  });

  it.each([
    ["actor", "actor-2", "workspace-1", 1],
    ["workspace", "actor-1", "workspace-2", 1],
    ["generation", "actor-1", "workspace-1", 2],
  ])(
    "remounts the Publishing client when %s changes",
    async (_name, actor, workspace, generation) => {
      const view = render(<ExistingAccountSetup notify={vi.fn()} />);
      await screen.findByText(
        "No social accounts connected to this workspace yet.",
      );
      const next = state(String(actor), String(workspace), Number(generation));
      fixture.renderState = next;
      fixture.setAuthoritative(next);
      view.rerender(<ExistingAccountSetup notify={vi.fn()} />);
      await waitFor(() =>
        expect(
          fixture.requests.filter(({ path }) => path.endsWith("/accounts")),
        ).toHaveLength(2),
      );
      expect(screen.queryByText(/Old account data/)).toBeNull();
    },
  );

  it("unmounts the Publishing client when the current actor signs out", async () => {
    const view = render(<ExistingAccountSetup notify={vi.fn()} />);
    await screen.findByText(
      "No social accounts connected to this workspace yet.",
    );
    const signedOut: WorkspaceFixture = {
      ...state(),
      status: "signed_out",
      actor: null,
      selectedWorkspace: null,
      generation: 2,
      current: () => fixture.renderState,
    };
    fixture.renderState = signedOut;
    fixture.setAuthoritative(signedOut);
    view.rerender(<ExistingAccountSetup notify={vi.fn()} />);
    expect(screen.getByRole("link", { name: "Sign in" })).toBeTruthy();
    expect(
      fixture.requests.filter(({ path }) => path.endsWith("/accounts")),
    ).toHaveLength(1);
  });

  it("uses actual Publishing reads, provider start, returned readiness and disconnect routes", async () => {
    const accountId = "e0000000-0000-4000-8000-000000000001";
    fixture.request.mockImplementation(async (path: string) => {
      if (path.endsWith("/accounts"))
        return [
          {
            id: accountId,
            revision: "7",
            provider: "tiktok",
            displayName: "Studio TikTok",
            handle: "@studio",
            status: "reconnect_required",
            grantedScopes: [],
            capabilities: [
              {
                mode: "tiktok_direct",
                available: false,
                reason: "reconnect_required",
              },
            ],
          },
        ];
      if (path.includes("/connections/tiktok"))
        throw new Error("provider setup unavailable");
      return [];
    });
    const view = render(<ExistingAccountSetup notify={vi.fn()} />);
    await screen.findByText(/Studio TikTok · reconnect_required/);
    expect(
      screen.getByRole("list", { name: "Publishing modes for Studio TikTok" })
        .textContent,
    ).toBe("TikTok · Direct · Unavailable · Reconnect required");
    expect(fixture.requests.map(({ path }) => path)).toContain(
      "/api/publishing/workspaces/:workspaceId/accounts",
    );

    fireEvent.click(screen.getByRole("button", { name: "Add account" }));
    await waitFor(() =>
      expect(
        fixture.requests.some(
          ({ path, options }) =>
            path.endsWith("/connections/tiktok") && options?.method === "POST",
        ),
      ).toBe(true),
    );

    const start = fixture.requests.find(({ path }) =>
      path.endsWith("/connections/tiktok"),
    );
    expect(JSON.parse(String(start?.options?.body))).toEqual({
      mode: "connect",
      requestKey: expect.stringMatching(/^[a-f0-9-]{36}$/u),
    });

    view.unmount();
    let revoked = false;
    fixture.request.mockImplementation(
      async (path: string, init?: RequestInit) => {
        if (
          path.endsWith(`/accounts/${accountId}/connection`) &&
          init?.method === "DELETE"
        ) {
          revoked = true;
          return {
            accountId,
            localAccessRevoked: true,
            providerRevocation: "unknown",
            replayed: false,
          };
        }
        if (path.endsWith("/accounts"))
          return [
            {
              id: accountId,
              revision: revoked ? "8" : "7",
              provider: "tiktok",
              displayName: "Studio TikTok",
              handle: "@studio",
              status: revoked ? "disabled" : "connected",
              grantedScopes: [],
              capabilities: [],
            },
          ];
        return [];
      },
    );
    render(<ExistingAccountSetup notify={vi.fn()} />);
    await screen.findByText(/Studio TikTok · connected/);
    fireEvent.click(screen.getByRole("button", { name: "Disconnect" }));
    await waitFor(() =>
      expect(
        fixture.requests.some(
          ({ path, options }) =>
            path.endsWith(`/accounts/${accountId}/connection`) &&
            options?.method === "DELETE",
        ),
      ).toBe(true),
    );
    const disconnected = fixture.requests.find(
      ({ path, options }) =>
        path.endsWith(`/accounts/${accountId}/connection`) &&
        options?.method === "DELETE",
    );
    expect(JSON.parse(String(disconnected?.options?.body))).toEqual({
      expectedAccountRevision: "7",
      requestKey: expect.stringMatching(/^[a-f0-9-]{36}$/u),
    });
    await screen.findByText("Current account is disconnected at revision 8.");
    expect(screen.getByText(/Studio TikTok · disabled/)).toBeTruthy();
    expect(
      fixture.requests.filter(({ options }) => options?.method === "DELETE"),
    ).toHaveLength(1);
  });

  it("loads OAuth choices and posts the selected subject with its current flow revision", async () => {
    window.history.replaceState(
      {},
      "",
      "/settings/account-setup?publishingFlow=10000000-0000-4000-8000-000000000001",
    );
    fixture.request.mockImplementation(async (path: string) => {
      if (path.endsWith("/select"))
        return {
          status: "complete",
          accountId: "10000000-0000-4000-8000-000000000003",
        };
      if (path.includes("/oauth/"))
        return {
          flowId: "10000000-0000-4000-8000-000000000001",
          revision: "2",
          provider: "tiktok",
          expiresAt: new Date(Date.now() + 300000).toISOString(),
          candidates: [
            {
              providerSubject: "subject-1",
              displayName: "Owned account",
              handle: "@owned",
              capabilities: {},
            },
            {
              providerSubject: "subject-2",
              displayName: "Other account",
              handle: null,
              capabilities: {},
            },
          ],
        };
      return [];
    });
    render(<ExistingAccountSetup notify={vi.fn()} />);
    await screen.findByRole("heading", { name: "Choose an account" });
    fireEvent.click(screen.getByLabelText(/Other account/));
    fireEvent.click(
      screen.getByRole("button", { name: "Connect selected account" }),
    );
    await waitFor(() =>
      expect(
        fixture.requests.some(
          ({ path, options }) =>
            path.endsWith("/10000000-0000-4000-8000-000000000001/select") &&
            options?.method === "POST",
        ),
      ).toBe(true),
    );
    const selection = fixture.requests.find(({ path }) =>
      path.endsWith("/10000000-0000-4000-8000-000000000001/select"),
    );
    expect(JSON.parse(String(selection?.options?.body))).toEqual({
      providerSubject: "subject-2",
      expectedFlowRevision: "2",
    });
    expect(
      fixture.requests.some(({ path }) =>
        /provisioning|supplier|offers|orders|checkout|billing/i.test(path),
      ),
    ).toBe(false);
  });

  it("drops old account rows and fences delayed old-scope errors", async () => {
    const oldConnect = deferred<{ authorizationUrl: string }>();
    let listCalls = 0;
    fixture.request.mockImplementation(
      (path: string, _options?: RequestInit) => {
        if (path.endsWith("/connections/tiktok")) return oldConnect.promise;
        if (path.endsWith("/accounts")) {
          listCalls++;
          return Promise.resolve(
            listCalls === 1
              ? [
                  {
                    id: "old-account",
                    revision: "7",
                    provider: "tiktok",
                    displayName: "Old account data",
                    handle: null,
                    status: "connected",
                    grantedScopes: [],
                    capabilities: [],
                  },
                ]
              : [],
          );
        }
        return Promise.resolve([]);
      },
    );
    const oldNotify = vi.fn();
    const view = render(<ExistingAccountSetup notify={oldNotify} />);
    await screen.findByText(/Old account data/);
    await waitFor(() =>
      expect(
        (
          screen.getByRole("button", {
            name: "Add account",
          }) as HTMLButtonElement
        ).disabled,
      ).toBe(false),
    );
    fireEvent.click(screen.getByRole("button", { name: "Add account" }));
    await waitFor(() =>
      expect(
        fixture.requests.some(({ path }) =>
          path.endsWith("/connections/tiktok"),
        ),
      ).toBe(true),
    );

    const next = state("actor-2", "workspace-2", 2);
    fixture.renderState = next;
    fixture.setAuthoritative(next);
    view.rerender(<ExistingAccountSetup notify={vi.fn()} />);
    await waitFor(() =>
      expect(
        fixture.requests.filter(({ path }) => path.endsWith("/accounts")),
      ).toHaveLength(2),
    );

    await act(async () => {
      oldConnect.reject(new Error("old workspace denied"));
      await oldConnect.promise.catch(() => undefined);
    });
    await waitFor(() =>
      expect(screen.queryByText(/Old account data/)).toBeNull(),
    );
    expect(oldNotify).not.toHaveBeenCalled();
    expect(
      fixture.requests.some(({ path }) => path.includes("old-account")),
    ).toBe(false);
  });
});
