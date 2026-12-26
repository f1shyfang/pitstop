// @vitest-environment jsdom

import {
  act,
  cleanup,
  fireEvent,
  render,
  screen,
} from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { Brand } from "@/components/fastlane/brand";
import type { PilotSummaryDto } from "@/modules/billing/presentation/pilot-summary";
import { PilotStoragePanel } from "./pilot-storage-panel";

const harness = vi.hoisted(() => ({
  workspace: {
    status: "ready" as "ready" | "loading" | "signed_out" | "error",
    generation: 1,
    actor: { id: "actor-a" },
    selectedWorkspace: {
      id: "workspace-a",
      name: "Studio",
      role: "owner" as "owner" | "member",
    },
  },
  request: vi.fn(),
}));
let workspaceSequence = 0;

vi.mock("@/components/providers/workspace-provider", () => ({
  useWorkspace: () => ({
    ...harness.workspace,
    current: () => harness.workspace,
  }),
}));
vi.mock("@/lib/client/api-fetch", () => ({
  useWorkspaceApi: () => ({ request: harness.request }),
}));
vi.mock("@/modules/creative/client/workspace-client", () => ({
  useWorkspace: () => ({
    status: harness.workspace.status === "ready" ? "ready" : "unavailable",
    id: harness.workspace.selectedWorkspace?.id,
    actorId: harness.workspace.actor?.id,
    generation: harness.workspace.generation,
  }),
  workspaceScopeKey: (workspace: {
    status: string;
    actorId?: string;
    id?: string;
    generation: string | number;
  }) =>
    `${workspace.status}:${workspace.actorId}:${workspace.id}:${workspace.generation}`,
}));
vi.mock("@/modules/brand/client/brand-workspace", () => ({
  BrandProductsWorkspace: () => <div>Products content</div>,
  BrandProfileWorkspace: () => <div>Brand profile content</div>,
}));
vi.mock("@/modules/brand/client/brand-media-library", () => ({
  BrandMediaLibrary: () => <div>Media content</div>,
}));
vi.mock("@/modules/intelligence/presentation/client", () => ({
  CompetitorClient: () => <div>Competitors content</div>,
}));
vi.mock("@/components/fastlane/ui", () => ({
  PageHeader: ({ title }: { title: string }) => <h1>{title}</h1>,
  Tabs: () => <nav>Brand tabs</nav>,
}));
vi.mock("@/components/fastlane/data", () => ({ brandTabs: [] }));

const activeSummary = (overrides: Record<string, unknown> = {}) =>
  ({
    state: "active",
    policyVersion: "mvp-free-pilot-v1",
    policyHash: "a".repeat(64),
    meters: {
      "intelligence.competitors": {
        limit: "10",
        kind: "capacity",
        totals: {
          state: "verified",
          used: "2",
          held: "0",
          knownUsedLowerBound: "2",
          knownHeldLowerBound: "0",
        },
        openingHeaderId: "competitor-header-a",
        openingSequence: "1",
        mutationBindingReady: true,
        overLimit: false,
        remaining: "8",
      },
      "storage.bytes": {
        limit: "1073741824",
        kind: "capacity",
        totals: {
          state: "verified",
          used: "268435456",
          held: "1048576",
          knownUsedLowerBound: "268435456",
          knownHeldLowerBound: "1048576",
        },
        openingHeaderId: "header-a",
        openingSequence: "1",
        mutationBindingReady: true,
        overLimit: false,
        remaining: "804257792",
      },
    },
    provisioning: {
      supplierPurchase: {
        state: "deferred",
        reason: "supplier_purchasing_deferred",
      },
      existingAccountSetupMeter: "publishing.connections",
    },
    ...overrides,
  }) as unknown as PilotSummaryDto;

const unconfiguredSummary: PilotSummaryDto = {
  state: "unconfigured",
  policyVersion: "mvp-free-pilot-v1",
  policyHash: null,
  meters: null,
  provisioning: {
    supplierPurchase: {
      state: "deferred",
      reason: "supplier_purchasing_deferred",
    },
    existingAccountSetupMeter: "publishing.connections",
  },
};

function setCryptoId(id: string) {
  vi.stubGlobal("crypto", { randomUUID: vi.fn(() => id) });
}

describe("pilot storage panel", () => {
  beforeEach(() => {
    workspaceSequence += 1;
    harness.workspace.status = "ready";
    harness.workspace.generation = 1;
    harness.workspace.actor = { id: "actor-a" };
    harness.workspace.selectedWorkspace = {
      id: `workspace-${workspaceSequence}`,
      name: "Studio",
      role: "owner",
    };
    harness.request.mockReset();
    harness.request.mockResolvedValue(unconfiguredSummary);
  });

  afterEach(() => {
    cleanup();
    vi.unstubAllGlobals();
  });

  it("requires owner acknowledgment, enrolls explicitly, and refreshes verified storage", async () => {
    const operationId = "c2dc8c7d-0928-4503-91e0-a2e5c8afdf31";
    setCryptoId(operationId);
    harness.request.mockResolvedValueOnce(unconfiguredSummary);
    harness.request.mockImplementation((_path: string, init?: RequestInit) => {
      if (init?.method === "POST")
        return Promise.resolve({
          ...activeSummary(),
          grantId: "grant-a",
          enrollment: {
            disclosureVersion: "pilot-storage-1gib-two-slots-v1",
            actorSlots: { used: 1, remaining: 1, limit: 2 },
          },
        });
      return Promise.resolve(activeSummary());
    });

    render(<PilotStoragePanel />);
    expect(await screen.findByText(/not enrolled/i)).toBeTruthy();
    expect(
      screen.getByText(
        /permanently uses one of your two pilot workspace slots/i,
      ),
    ).toBeTruthy();
    const enrollButton = screen.getByRole("button", {
      name: "Enroll this workspace",
    }) as HTMLButtonElement;
    expect(enrollButton.disabled).toBe(true);
    fireEvent.click(
      screen.getByRole("checkbox", {
        name: /i understand this enrollment permanently uses one of my two pilot workspace slots/i,
      }),
    );
    expect(enrollButton.disabled).toBe(false);
    fireEvent.click(enrollButton);

    expect(
      await screen.findByText(/256 MiB used and 1 MiB reserved/i),
    ).toBeTruthy();
    expect(screen.getByText(/767 MiB available/i)).toBeTruthy();
    const posts = harness.request.mock.calls.filter(
      ([, init]) => (init as RequestInit | undefined)?.method === "POST",
    );
    expect(posts).toHaveLength(1);
    expect(JSON.parse((posts[0][1] as RequestInit).body as string)).toEqual({
      operationId,
    });
    expect(harness.request.mock.calls).toHaveLength(3);
  });

  it("does not offer enrollment to a member", async () => {
    harness.workspace.selectedWorkspace = {
      id: "workspace-a",
      name: "Studio",
      role: "member",
    };
    render(<PilotStoragePanel />);
    expect(await screen.findByText(/not enrolled/i)).toBeTruthy();
    expect(screen.getByText(/only a workspace owner can enroll/i)).toBeTruthy();
    expect(
      screen.queryByRole("button", { name: /enroll this workspace/i }),
    ).toBeNull();
  });

  it("reuses the same operation id when an explicit enrollment is retried", async () => {
    const operationId = "d96bbfd7-7367-4ecd-8cd8-e9080c6c0746";
    setCryptoId(operationId);
    let postAttempts = 0;
    harness.request.mockResolvedValueOnce(unconfiguredSummary);
    harness.request.mockImplementation((_path: string, init?: RequestInit) => {
      if (init?.method === "POST") {
        postAttempts += 1;
        if (postAttempts === 1) return Promise.reject(new Error("offline"));
        return Promise.resolve({
          ...activeSummary(),
          grantId: "grant-a",
          enrollment: {
            disclosureVersion: "pilot-storage-1gib-two-slots-v1",
            actorSlots: { used: 1, remaining: 1, limit: 2 },
          },
        });
      }
      return Promise.resolve(activeSummary());
    });
    render(<PilotStoragePanel />);
    await screen.findByText(/not enrolled/i);
    fireEvent.click(screen.getByRole("checkbox"));
    fireEvent.click(
      screen.getByRole("button", { name: "Enroll this workspace" }),
    );
    expect(await screen.findByRole("alert")).toBeTruthy();
    fireEvent.click(
      screen.getByRole("button", { name: "Enroll this workspace" }),
    );
    await screen.findByText(/pilot storage is active/i);
    const posts = harness.request.mock.calls.filter(
      ([, init]) => (init as RequestInit | undefined)?.method === "POST",
    );
    expect(posts).toHaveLength(2);
    const operationIds = posts.map(
      ([, init]) =>
        JSON.parse((init as RequestInit).body as string).operationId,
    );
    expect(operationIds).toEqual([operationId, operationId]);
  });

  it("does not present unavailable storage as usable capacity", async () => {
    harness.request.mockResolvedValue(
      activeSummary({
        meters: {
          "storage.bytes": {
            limit: "1073741824",
            kind: "capacity",
            totals: {
              state: "unavailable",
              used: null,
              held: null,
              knownUsedLowerBound: "0",
              knownHeldLowerBound: "0",
              reason: "missing_source_binding",
            },
            openingHeaderId: "header-a",
            openingSequence: "1",
            mutationBindingReady: false,
            overLimit: null,
            remaining: null,
          },
        },
      }),
    );
    render(<PilotStoragePanel />);
    expect(
      await screen.findByText(/storage usage could not be verified/i),
    ).toBeTruthy();
    expect(screen.queryByText(/\d+ MiB available/i)).toBeNull();
  });

  it("keeps revoked storage unavailable and explains the permanent slot", async () => {
    harness.request.mockResolvedValue(activeSummary({ state: "revoked" }));
    render(<PilotStoragePanel />);
    expect(
      await screen.findByText(/pilot storage access was revoked/i),
    ).toBeTruthy();
    expect(screen.getByText(/permanent pilot slot remains used/i)).toBeTruthy();
    expect(
      screen.queryByRole("button", { name: /enroll this workspace/i }),
    ).toBeNull();
  });

  const missingCompetitorBinding = activeSummary({
    meters: {
      "intelligence.competitors": {
        limit: "10",
        kind: "capacity",
        totals: {
          state: "unavailable",
          used: null,
          held: null,
          knownUsedLowerBound: "0",
          knownHeldLowerBound: "0",
          reason: "missing_source_binding",
        },
        openingHeaderId: "competitor-header-a",
        openingSequence: "1",
        mutationBindingReady: false,
        overLimit: null,
        remaining: null,
      },
      "storage.bytes": activeSummary().meters?.["storage.bytes"] ?? {},
    },
  });

  it("offers the disclosed recovery only to an active owner with a missing source binding", async () => {
    harness.request.mockResolvedValue(missingCompetitorBinding);
    render(<PilotStoragePanel />);
    expect(
      await screen.findByRole("heading", {
        name: "Restore competitor capacity tracking",
      }),
    ).toBeTruthy();
    expect(
      screen.getByText(/archived competitors are recorded separately/i),
    ).toBeTruthy();
    expect(
      screen.getByRole("button", { name: "Record current inventory" }),
    ).toBeTruthy();

    cleanup();
    harness.workspace.selectedWorkspace = {
      id: "workspace-a",
      name: "Studio",
      role: "member",
    };
    render(<PilotStoragePanel />);
    await screen.findByText(/pilot storage is active/i);
    expect(
      screen.queryByRole("button", { name: /record current inventory/i }),
    ).toBeNull();

    cleanup();
    harness.workspace.selectedWorkspace = {
      id: "workspace-a",
      name: "Studio",
      role: "owner",
    };
    harness.request.mockResolvedValue(
      activeSummary({
        meters: {
          ...(missingCompetitorBinding.meters ?? {}),
          "intelligence.competitors": {
            ...(missingCompetitorBinding.meters?.["intelligence.competitors"] ??
              {}),
            totals: {
              state: "unavailable",
              used: null,
              held: null,
              knownUsedLowerBound: "0",
              knownHeldLowerBound: "0",
              reason: "ambiguous_backing",
            },
          },
        },
      }),
    );
    render(<PilotStoragePanel />);
    await screen.findByText(/pilot storage is active/i);
    expect(
      screen.queryByRole("button", { name: /record current inventory/i }),
    ).toBeNull();
  });

  it.each(["offline", "workspace busy"])(
    "retains an uncertain recovery key after %s and presents the historical receipt separately from current status",
    async (failure) => {
      const operationId = "1b7622db-6739-4fa3-8333-58be0152e154";
      setCryptoId(operationId);
      let postAttempts = 0;
      harness.request.mockImplementation(
        (_path: string, init?: RequestInit) => {
          if (init?.method === "POST") {
            postAttempts += 1;
            if (postAttempts === 1)
              return Promise.reject(
                failure === "offline"
                  ? new Error("offline")
                  : Object.assign(new Error("Workspace is busy."), {
                      status: 409,
                      code: "CONFLICT",
                    }),
              );
            return Promise.resolve({
              delivery: "replayed",
              receipt: {
                evidenceId: "evidence-a",
                workspaceId: "workspace-a",
                grantId: "grant-a",
                observedAt: "2026-11-05T00:00:00.000Z",
                activeCompetitors: "12",
                archivedCompetitors: "3",
              },
            });
          }
          return Promise.resolve(missingCompetitorBinding);
        },
      );

      render(<PilotStoragePanel />);
      await screen.findByRole("heading", {
        name: "Restore competitor capacity tracking",
      });
      fireEvent.click(
        screen.getByRole("checkbox", {
          name: /record the current competitor inventory/i,
        }),
      );
      const button = screen.getByRole("button", {
        name: "Record current inventory",
      });
      fireEvent.click(button);
      expect((await screen.findByRole("alert")).textContent).toMatch(
        /retry to safely check the same request/i,
      );
      fireEvent.click(button);
      expect(
        await screen.findByText(/original saved observation for your request/i),
      ).toBeTruthy();
      expect(
        screen.getByText(/12 active and 3 archived competitors/i),
      ).toBeTruthy();
      expect(
        screen.getByText(
          /historical receipt; the pilot summary above shows the latest status read/i,
        ),
      ).toBeTruthy();
      const posts = harness.request.mock.calls.filter(
        ([, init]) => (init as RequestInit | undefined)?.method === "POST",
      );
      expect(posts).toHaveLength(2);
      expect(
        posts.map(
          ([, init]) =>
            JSON.parse((init as RequestInit).body as string).operationId,
        ),
      ).toEqual([operationId, operationId]);
    },
  );

  it("reuses a pending recovery intent after same-owner provider generation refresh and fences the old completion", async () => {
    const operationId = "cc002c15-93b8-4995-a6d2-774d729bda3d";
    vi.stubGlobal("crypto", {
      randomUUID: vi
        .fn()
        .mockReturnValueOnce(operationId)
        .mockReturnValueOnce("f0214ed2-a55c-47ca-bd15-1c5583ca8e68"),
    });
    let resolveOldPost: ((value: unknown) => void) | undefined;
    harness.request.mockImplementation((_path: string, init?: RequestInit) => {
      if (init?.method === "POST") {
        if (resolveOldPost)
          return Promise.resolve({
            delivery: "replayed",
            receipt: {
              evidenceId: "evidence-new",
              workspaceId: "workspace-a",
              grantId: "grant-a",
              observedAt: "2026-11-05T00:00:00.000Z",
              activeCompetitors: "2",
              archivedCompetitors: "0",
            },
          });
        return new Promise((resolve) => {
          resolveOldPost = resolve;
        });
      }
      return Promise.resolve(missingCompetitorBinding);
    });

    const notify = vi.fn();
    const view = render(<Brand path="/brand" notify={notify} />);
    await screen.findByRole("heading", {
      name: "Restore competitor capacity tracking",
    });
    fireEvent.click(
      screen.getByRole("checkbox", {
        name: /record the current competitor inventory/i,
      }),
    );
    fireEvent.click(
      screen.getByRole("button", { name: "Record current inventory" }),
    );

    harness.workspace.status = "loading";
    harness.workspace.generation += 1;
    view.unmount();
    harness.workspace.status = "ready";
    render(<Brand path="/brand" notify={notify} />);
    await screen.findByRole("heading", {
      name: "Restore competitor capacity tracking",
    });
    fireEvent.click(
      screen.getByRole("checkbox", {
        name: /record the current competitor inventory/i,
      }),
    );
    fireEvent.click(
      screen.getByRole("button", { name: "Record current inventory" }),
    );

    expect(
      await screen.findByText(/original saved observation for your request/i),
    ).toBeTruthy();
    await act(async () => {
      if (!resolveOldPost)
        throw new Error("Old recovery request was not dispatched.");
      resolveOldPost({
        delivery: "accepted",
        receipt: {
          evidenceId: "evidence-old",
          workspaceId: "workspace-a",
          grantId: "grant-a",
          observedAt: "2026-11-04T00:00:00.000Z",
          activeCompetitors: "1",
          archivedCompetitors: "0",
        },
      });
    });

    const posts = harness.request.mock.calls.filter(
      ([, init]) => (init as RequestInit | undefined)?.method === "POST",
    );
    expect(posts).toHaveLength(2);
    expect(
      posts.map(
        ([, init]) =>
          JSON.parse((init as RequestInit).body as string).operationId,
      ),
    ).toEqual([operationId, operationId]);
    expect(screen.queryByRole("alert")).toBeNull();
    expect(
      screen.getByText(/2 active and 0 archived competitors/i),
    ).toBeTruthy();
  });

  it("does not let a stale recovery completion change a newer actor and workspace view", async () => {
    let resolveOldPost: ((value: unknown) => void) | undefined;
    harness.request.mockImplementation((_path: string, init?: RequestInit) => {
      if (init?.method === "POST")
        return new Promise((resolve) => {
          resolveOldPost = resolve;
        });
      return Promise.resolve(missingCompetitorBinding);
    });
    const view = render(<PilotStoragePanel />);
    await screen.findByRole("heading", {
      name: "Restore competitor capacity tracking",
    });
    fireEvent.click(
      screen.getByRole("checkbox", {
        name: /record the current competitor inventory/i,
      }),
    );
    fireEvent.click(
      screen.getByRole("button", { name: "Record current inventory" }),
    );

    harness.workspace.actor = { id: "actor-b" };
    harness.workspace.generation += 1;
    harness.workspace.selectedWorkspace = {
      id: "workspace-b",
      name: "Other studio",
      role: "owner",
    };
    harness.request.mockResolvedValueOnce(activeSummary());
    view.rerender(<PilotStoragePanel />);
    expect(
      await screen.findByText(/256 mib used and 1 mib reserved/i),
    ).toBeTruthy();
    await act(async () => {
      if (!resolveOldPost)
        throw new Error("Old recovery request was not dispatched.");
      resolveOldPost({
        delivery: "accepted",
        receipt: {
          evidenceId: "evidence-old",
          workspaceId: "workspace-a",
          grantId: "grant-a",
          observedAt: "2026-11-04T00:00:00.000Z",
          activeCompetitors: "1",
          archivedCompetitors: "0",
        },
      });
    });
    expect(
      screen.queryByRole("heading", {
        name: "Saved competitor inventory receipt",
      }),
    ).toBeNull();
    expect(
      screen.queryByRole("button", { name: /record current inventory/i }),
    ).toBeNull();
  });

  it("uses a separate recovery intent after an actual actor and workspace remount", async () => {
    const firstOperation = "cc002c15-93b8-4995-a6d2-774d729bda3d";
    const secondOperation = "f0214ed2-a55c-47ca-bd15-1c5583ca8e68";
    vi.stubGlobal("crypto", {
      randomUUID: vi
        .fn()
        .mockReturnValueOnce(firstOperation)
        .mockReturnValueOnce(secondOperation),
    });
    let resolveOldPost: ((value: unknown) => void) | undefined;
    let postAttempt = 0;
    harness.request.mockImplementation((_path: string, init?: RequestInit) => {
      if (init?.method === "POST") {
        postAttempt += 1;
        if (postAttempt === 1)
          return new Promise((resolve) => {
            resolveOldPost = resolve;
          });
        return Promise.resolve({
          delivery: "accepted",
          receipt: {
            evidenceId: "evidence-b",
            workspaceId: "workspace-b",
            grantId: "grant-b",
            observedAt: "2026-11-05T00:00:00.000Z",
            activeCompetitors: "4",
            archivedCompetitors: "1",
          },
        });
      }
      return Promise.resolve(missingCompetitorBinding);
    });

    const notify = vi.fn();
    const view = render(<Brand path="/brand" notify={notify} />);
    await screen.findByRole("heading", {
      name: "Restore competitor capacity tracking",
    });
    fireEvent.click(
      screen.getByRole("checkbox", {
        name: /record the current competitor inventory/i,
      }),
    );
    fireEvent.click(
      screen.getByRole("button", { name: "Record current inventory" }),
    );

    harness.workspace.status = "loading";
    harness.workspace.generation += 1;
    view.unmount();
    harness.workspace.actor = { id: "actor-b" };
    harness.workspace.selectedWorkspace = {
      id: "workspace-b",
      name: "Other studio",
      role: "owner",
    };
    harness.workspace.status = "ready";
    render(<Brand path="/brand" notify={notify} />);
    await screen.findByRole("heading", {
      name: "Restore competitor capacity tracking",
    });
    fireEvent.click(
      screen.getByRole("checkbox", {
        name: /record the current competitor inventory/i,
      }),
    );
    fireEvent.click(
      screen.getByRole("button", { name: "Record current inventory" }),
    );
    expect(
      await screen.findByText(/4 active and 1 archived competitors/i),
    ).toBeTruthy();
    await act(async () => {
      if (!resolveOldPost)
        throw new Error("Old recovery request was not dispatched.");
      resolveOldPost({
        delivery: "accepted",
        receipt: {
          evidenceId: "evidence-a",
          workspaceId: "workspace-a",
          grantId: "grant-a",
          observedAt: "2026-11-04T00:00:00.000Z",
          activeCompetitors: "1",
          archivedCompetitors: "0",
        },
      });
    });

    const posts = harness.request.mock.calls.filter(
      ([, init]) => (init as RequestInit | undefined)?.method === "POST",
    );
    expect(posts).toHaveLength(2);
    expect(
      posts.map(
        ([, init]) =>
          JSON.parse((init as RequestInit).body as string).operationId,
      ),
    ).toEqual([firstOperation, secondOperation]);
    expect(
      screen.getByText(/4 active and 1 archived competitors/i),
    ).toBeTruthy();
    expect(screen.queryByRole("alert")).toBeNull();
  });

  it("keeps an accepted recovery read-only after a summary GET failure and app remount", async () => {
    const operationId = "116e8958-8e93-4691-a66e-c4c752989482";
    setCryptoId(operationId);
    let getAttempts = 0;
    harness.request.mockImplementation((_path: string, init?: RequestInit) => {
      if (init?.method === "POST")
        return Promise.resolve({
          delivery: "accepted",
          receipt: {
            evidenceId: "evidence-a",
            workspaceId: "workspace-a",
            grantId: "grant-a",
            observedAt: "2026-11-05T00:00:00.000Z",
            activeCompetitors: "2",
            archivedCompetitors: "1",
          },
        });
      getAttempts += 1;
      if (getAttempts === 1 || getAttempts === 3)
        return Promise.resolve(missingCompetitorBinding);
      if (getAttempts === 4) return Promise.resolve(activeSummary());
      return Promise.reject(new Error("summary read unavailable"));
    });

    const notify = vi.fn();
    const view = render(<Brand path="/brand" notify={notify} />);
    await screen.findByRole("heading", {
      name: "Restore competitor capacity tracking",
    });
    fireEvent.click(
      screen.getByRole("checkbox", {
        name: /record the current competitor inventory/i,
      }),
    );
    fireEvent.click(
      screen.getByRole("button", { name: "Record current inventory" }),
    );
    expect(
      await screen.findByText(
        /observation was saved, but current pilot status could not be refreshed/i,
      ),
    ).toBeTruthy();
    expect(
      screen.queryByRole("button", { name: /record current inventory/i }),
    ).toBeNull();

    harness.workspace.status = "loading";
    harness.workspace.generation += 1;
    view.unmount();
    harness.workspace.status = "ready";
    render(<Brand path="/brand" notify={notify} />);
    expect(
      await screen.findByText(
        /latest read competitor capacity: capacity could not be verified/i,
      ),
    ).toBeTruthy();
    expect(
      screen.getByRole("heading", {
        name: "Saved competitor inventory receipt",
      }),
    ).toBeTruthy();
    expect(
      screen.queryByRole("button", { name: /record current inventory/i }),
    ).toBeNull();
    fireEvent.click(
      screen.getByRole("button", { name: "Refresh current status" }),
    );
    expect(
      await screen.findByText(
        /latest read competitor capacity: 2 active and 0 held/i,
      ),
    ).toBeTruthy();
    expect(getAttempts).toBe(4);
    expect(
      harness.request.mock.calls.filter(
        ([, init]) => (init as RequestInit | undefined)?.method === "POST",
      ),
    ).toHaveLength(1);
  });

  it("handles ALREADY_RECOVERED by refreshing current status without another mutation", async () => {
    const operationId = "e9fd007c-0bec-4f89-b726-cc7f5f997cbe";
    setCryptoId(operationId);
    let getAttempts = 0;
    harness.request.mockImplementation((_path: string, init?: RequestInit) => {
      if (init?.method === "POST")
        return Promise.reject(
          Object.assign(new Error("already recovered"), {
            code: "ALREADY_RECOVERED",
            status: 409,
          }),
        );
      getAttempts += 1;
      return Promise.resolve(
        getAttempts === 1
          ? missingCompetitorBinding
          : activeSummary({
              meters: {
                ...activeSummary().meters,
                "intelligence.competitors": {
                  limit: "10",
                  kind: "capacity",
                  totals: {
                    state: "verified",
                    used: "3",
                    held: "0",
                    knownUsedLowerBound: "3",
                    knownHeldLowerBound: "0",
                  },
                  openingHeaderId: "recovered-header",
                  openingSequence: "2",
                  mutationBindingReady: true,
                  overLimit: false,
                  remaining: "7",
                },
              },
            }),
      );
    });

    render(<PilotStoragePanel />);
    await screen.findByRole("heading", {
      name: "Restore competitor capacity tracking",
    });
    fireEvent.click(
      screen.getByRole("checkbox", {
        name: /record the current competitor inventory/i,
      }),
    );
    fireEvent.click(
      screen.getByRole("button", { name: "Record current inventory" }),
    );

    expect(
      await screen.findByText(
        /competitor recovery is already recorded for this grant/i,
      ),
    ).toBeTruthy();
    expect(
      screen.getByText(/latest read competitor capacity: 3 active and 0 held/i),
    ).toBeTruthy();
    expect(
      screen.queryByRole("alert", {
        name: /retry to safely check the same request/i,
      }),
    ).toBeNull();
    expect(
      screen.queryByRole("button", { name: /record current inventory/i }),
    ).toBeNull();
    expect(
      harness.request.mock.calls.filter(
        ([, init]) => (init as RequestInit | undefined)?.method === "POST",
      ),
    ).toHaveLength(1);
    expect(getAttempts).toBe(2);
  });

  it("shows the panel on Brand pages except competitors", async () => {
    const profile = render(<Brand path="/brand" notify={vi.fn()} />);
    expect(
      await screen.findByRole("heading", { name: "Free pilot storage" }),
    ).toBeTruthy();
    profile.unmount();
    harness.request.mockClear();
    render(<Brand path="/brand/competitors" notify={vi.fn()} />);
    expect(
      screen.queryByRole("heading", { name: "Free pilot storage" }),
    ).toBeNull();
    await act(async () => Promise.resolve());
    expect(harness.request).not.toHaveBeenCalled();
  });

  it("ignores a late response from a previous workspace scope", async () => {
    let resolveFirst!: (value: PilotSummaryDto) => void;
    harness.request.mockImplementationOnce(
      () => new Promise((resolve) => (resolveFirst = resolve)),
    );
    harness.request.mockResolvedValueOnce(activeSummary());
    const view = render(<PilotStoragePanel />);
    harness.workspace.selectedWorkspace = {
      id: "workspace-b",
      name: "Second workspace",
      role: "owner",
    };
    harness.workspace.generation += 1;
    view.rerender(<PilotStoragePanel />);
    expect(
      await screen.findByText(/256 MiB used and 1 MiB reserved/i),
    ).toBeTruthy();
    await act(async () => resolveFirst(unconfiguredSummary));
    expect(screen.queryByText(/not enrolled/i)).toBeNull();
  });
});
