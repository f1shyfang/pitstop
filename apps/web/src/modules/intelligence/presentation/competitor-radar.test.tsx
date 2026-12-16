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
import { ApiError } from "@/lib/client/api-fetch";
import { RadarClient } from "./client";

const mocks = vi.hoisted(() => ({ request: vi.fn() }));
let workspace = {
  status: "ready",
  actor: { id: "actor-a" },
  selectedWorkspace: { id: "workspace-a", role: "owner" },
  generation: 1,
  current: () => workspace,
};
vi.mock("@/components/providers/workspace-provider", () => ({
  useWorkspace: () => workspace,
}));
vi.mock("@/lib/client/api-fetch", async (original) => ({
  ...(await original<typeof import("@/lib/client/api-fetch")>()),
  useWorkspaceApi: () => ({ request: mocks.request }),
}));
const ids = [
    "aaaaaaaa-bbbb-4ccc-8ddd-eeeeeeeeeee1",
    "aaaaaaaa-bbbb-4ccc-8ddd-eeeeeeeeeee2",
  ],
  jobId = "bbbbbbbb-cccc-4ddd-8eee-fffffffffff1",
  resultJobId = "bbbbbbbb-cccc-4ddd-8eee-fffffffffff2";
function radar(changes: Record<string, unknown> = {}) {
  return {
    generation: 1,
    status: "never_researched",
    activeCompetitorCount: 2,
    newestRefresh: null,
    lastSuccessfulAt: null,
    observations: [],
    resultJobId: null,
    resultState: null,
    deliveredCount: 0,
    unavailableCount: 0,
    page: 1,
    pageCount: 1,
    openRefreshes: [],
    ...changes,
  };
}
function finding(
  excerpt = "A real observed ad",
  changes: Record<string, unknown> = {},
) {
  return {
    id: "cccccccc-dddd-4eee-8fff-aaaaaaaaaaa1",
    competitor_id: ids[0],
    target_version: 1,
    current_target_version: 1,
    captured_revision: 2,
    excerpt,
    reference_url: "https://example.test/ad",
    captured_at: "2026-12-16T10:00:00.000Z",
    observed_at: null,
    stale: false,
    ...changes,
  };
}
beforeEach(() => {
  workspace = {
    status: "ready",
    actor: { id: "actor-a" },
    selectedWorkspace: { id: "workspace-a", role: "owner" },
    generation: 1,
    current: () => workspace,
  };
  vi.clearAllMocks();
});
afterEach(() => {
  cleanup();
  vi.useRealTimers();
});
function fixture() {
  const data = {
    radar: radar(),
    competitors: ids.map((id, index) => ({
      id,
      name: index ? "Beta" : "Acme",
      website: null,
      description: "",
      metaPageId: String(1000 + index),
      version: 1,
    })),
    available: true,
    capError: null as Error | null,
    radarError: null as Error | null,
  };
  const calls: Array<{ path: string; body: string; key: string | null }> = [];
  const handlers = {
    write: async (path: string): Promise<unknown> => {
      if (path.endsWith("/research-jobs")) {
        data.radar = radar({
          status: "queued",
          newestRefresh: {
            id: jobId,
            state: "queued",
            reason: null,
            finishedAt: null,
            cancelRequested: false,
            unresolved: true,
            unknownCount: 0,
          },
          openRefreshes: [
            {
              id: jobId,
              state: "queued",
              cancelRequested: false,
              unknownCount: 0,
              plannedCount: 2,
              completedCount: 0,
            },
          ],
        });
        return { id: jobId, state: "queued" };
      }
      return { id: jobId, state: "queued", cancelRequested: true };
    },
    readRadar: async (_path: string): Promise<unknown> => {
      if (data.radarError) throw data.radarError;
      return structuredClone(data.radar);
    },
  };
  mocks.request.mockImplementation(async (path: string, init?: RequestInit) => {
    if (init?.method === "POST") {
      calls.push({
        path,
        body: String(init.body),
        key: new Headers(init.headers).get("Idempotency-Key"),
      });
      return handlers.write(path);
    }
    if (path.includes("/radar")) return handlers.readRadar(path);
    if (path.endsWith("/competitors")) return structuredClone(data.competitors);
    if (path.endsWith("/capabilities")) {
      if (data.capError) throw data.capError;
      return {
        research: {
          competitorAds: {
            available: data.available,
            unavailableReasons: data.available
              ? []
              : ["competitor_policy_not_configured"],
          },
        },
      };
    }
    throw Error(`Unexpected UI request ${path}`);
  });
  const notify = vi.fn(),
    view = render(<RadarClient notify={notify} />);
  return { data, calls, handlers, notify, view };
}
async function choose() {
  fireEvent.click(await screen.findByLabelText("Select Acme"));
  fireEvent.click(screen.getByLabelText("Use 1 Pilot research unit"));
}
describe("explicit scoped competitor Radar", () => {
  it("requires visible mapped selection and one-unit confirmation, then submits exact versions once", async () => {
    const f = fixture();
    await screen.findByLabelText("Select Acme");
    expect(screen.getByRole("button", { name: "Refresh ads" })).toHaveProperty(
      "disabled",
      true,
    );
    expect(f.calls).toHaveLength(0);
    await choose();
    fireEvent.click(screen.getByRole("button", { name: "Refresh ads" }));
    fireEvent.click(screen.getByRole("button", { name: "Refresh ads" }));
    await waitFor(() => expect(f.calls).toHaveLength(1));
    expect(JSON.parse(f.calls[0]?.body ?? "{}")).toEqual({
      type: "competitor_ads",
      competitorIds: [ids[0]],
      expectedVersions: { [ids[0] ?? ""]: 1 },
    });
    expect(f.calls[0]?.key).toMatch(/^[0-9a-f-]{36}$/u);
    expect(f.notify).toHaveBeenCalledWith("Research request accepted.");
  });
  it("retains exact retry through an outage and target change, then requires review after definitive conflict", async () => {
    const f = fixture();
    f.handlers.write = async () => {
      throw new ApiError("PROVIDER_UNAVAILABLE", "Response was lost.", 503);
    };
    await choose();
    fireEvent.click(screen.getByRole("button", { name: "Refresh ads" }));
    await screen.findByRole("button", { name: "Retry research request" });
    const original = f.calls[0];
    f.data.available = false;
    f.data.competitors[0].version = 2;
    fireEvent.click(screen.getByRole("button", { name: "Reload Radar" }));
    await screen.findByText(/competitor policy not configured/iu);
    f.handlers.write = async () => {
      throw new ApiError("CONFLICT", "Competitor version changed.", 409);
    };
    fireEvent.click(
      screen.getByRole("button", { name: "Retry research request" }),
    );
    await waitFor(() => expect(f.calls).toHaveLength(2));
    expect(f.calls[1]).toEqual(original);
    await screen.findByText(/Reload Radar to review/);
    expect(
      screen.queryByRole("button", { name: "Retry research request" }),
    ).toBeNull();
    expect(screen.getByRole("button", { name: "Refresh ads" })).toHaveProperty(
      "disabled",
      true,
    );
    f.data.available = true;
    f.handlers.write = async () => ({ id: jobId, state: "queued" });
    fireEvent.click(screen.getByRole("button", { name: "Reload Radar" }));
    await choose();
    await waitFor(() =>
      expect(
        screen.getByRole("button", { name: "Refresh ads" }),
      ).toHaveProperty("disabled", false),
    );
    fireEvent.click(screen.getByRole("button", { name: "Refresh ads" }));
    await waitFor(() => expect(f.calls).toHaveLength(3));
    expect(JSON.parse(f.calls[2]?.body ?? "{}").expectedVersions).toEqual({
      [ids[0] ?? ""]: 2,
    });
    expect(f.calls[2]?.key).not.toBe(original?.key);
  });
  it("keeps owner cancellation available when capabilities fail, and never submits a second new start", async () => {
    const f = fixture();
    f.data.radar = radar({
      status: "outcome_unknown",
      newestRefresh: {
        id: jobId,
        state: "running",
        reason: null,
        finishedAt: null,
        cancelRequested: false,
        unresolved: true,
        unknownCount: 1,
      },
      openRefreshes: [
        {
          id: jobId,
          state: "running",
          cancelRequested: false,
          unknownCount: 1,
          plannedCount: 2,
          completedCount: 0,
        },
      ],
    });
    f.data.capError = Error("Readiness is unavailable.");
    fireEvent.click(screen.getByRole("button", { name: "Reload Radar" }));
    fireEvent.click(
      await screen.findByRole("button", { name: `Cancel research ${jobId}` }),
    );
    await waitFor(() => expect(f.calls).toHaveLength(1));
    expect(f.calls[0]?.path).toContain(`/research-jobs/${jobId}`);
    expect(JSON.parse(f.calls[0]?.body ?? "{}")).toEqual({ action: "cancel" });
    expect(screen.getByRole("button", { name: "Refresh ads" })).toHaveProperty(
      "disabled",
      true,
    );
  });
  it("labels settled deliveries retained from a cancelled refresh", async () => {
    const f = fixture();
    f.data.radar = radar({
      status: "cancelled_partial",
      resultJobId,
      resultState: "partial",
      resultCancelled: true,
      deliveredCount: 1,
      observations: [finding()],
      newestRefresh: {
        id: resultJobId,
        state: "cancelled",
        unresolved: false,
        cancelRequested: true,
        unknownCount: 0,
      },
    });
    fireEvent.click(screen.getByRole("button", { name: "Reload Radar" }));
    await screen.findByText("A real observed ad");
    expect(screen.getByText(/delivered before cancellation/i)).toBeTruthy();
    expect(screen.queryByText("Previous research findings")).toBeNull();
  });
  it("allows member reads with safe provenance, target versions and capture time but hides owner writes", async () => {
    workspace.selectedWorkspace.role = "member";
    const f = fixture();
    f.data.radar = radar({
      status: "observations",
      resultJobId,
      resultState: "succeeded",
      deliveredCount: 1,
      lastSuccessfulAt: "2026-12-16T10:00:00.000Z",
      observations: [finding()],
    });
    fireEvent.click(screen.getByRole("button", { name: "Reload Radar" }));
    await screen.findByText("A real observed ad");
    expect(screen.getByText(/Captured/)).toBeTruthy();
    expect(screen.getByText(/Acme.*version 1/)).toBeTruthy();
    expect(
      screen.getByRole("link", { name: "View Meta Ad Library source" }),
    ).toHaveProperty("rel", "noopener noreferrer");
    expect(screen.queryByRole("button", { name: "Refresh ads" })).toBeNull();
    expect(f.calls).toHaveLength(0);
  });
  it("binds page2 to the exact result job and offers page1 recovery after a changed-result conflict", async () => {
    const f = fixture();
    f.data.radar = radar({
      status: "observations",
      resultJobId,
      resultState: "succeeded",
      deliveredCount: 101,
      unavailableCount: 99,
      pageCount: 2,
      observations: [finding("First-page ad")],
    });
    fireEvent.click(screen.getByRole("button", { name: "Reload Radar" }));
    await screen.findByText("First-page ad");
    f.handlers.readRadar = async (path) => {
      if (path.includes("page=2"))
        throw new ApiError("CONFLICT", "Results changed.", 409);
      return structuredClone(f.data.radar);
    };
    fireEvent.click(screen.getByRole("button", { name: "Next page" }));
    await screen.findByRole("button", { name: "Reload first page" });
    expect(mocks.request).toHaveBeenCalledWith(
      expect.stringContaining(`jobId=${resultJobId}&page=2`),
      expect.anything(),
    );
    expect(screen.queryByText("First-page ad")).toBeNull();
    fireEvent.click(screen.getByRole("button", { name: "Reload first page" }));
    await screen.findByText("First-page ad");
  });
  it("withholds unsafe links and stale citations, and distinguishes unavailable findings from a true zero", async () => {
    const f = fixture();
    f.data.radar = radar({
      status: "partial",
      resultJobId,
      resultState: "partial",
      deliveredCount: 3,
      unavailableCount: 1,
      observations: [
        finding("Safe excerpt", { reference_url: "javascript:alert(1)" }),
        finding("Stale private excerpt", {
          id: "cccccccc-dddd-4eee-8fff-aaaaaaaaaaa2",
          stale: true,
          current_target_version: 2,
        }),
      ],
    });
    fireEvent.click(screen.getByRole("button", { name: "Reload Radar" }));
    await screen.findByText("Safe excerpt");
    expect(
      screen.queryByRole("link", { name: "View Meta Ad Library source" }),
    ).toBeNull();
    expect(screen.queryByText("Stale private excerpt")).toBeNull();
    expect(screen.queryByText("No ads returned")).toBeNull();
  });
  it("clears pending commands and findings on role or workspace changes including late completion", async () => {
    const f = fixture();
    let finish: (value: unknown) => void = () => {};
    f.handlers.write = () =>
      new Promise((resolve) => {
        finish = resolve;
      });
    await choose();
    fireEvent.click(screen.getByRole("button", { name: "Refresh ads" }));
    await waitFor(() => expect(f.calls).toHaveLength(1));
    workspace = {
      ...workspace,
      selectedWorkspace: { id: "workspace-b", role: "member" },
      generation: 2,
    };
    f.view.rerender(<RadarClient notify={f.notify} />);
    await act(async () => finish({ id: jobId, state: "queued" }));
    expect(f.notify).not.toHaveBeenCalled();
    expect(
      screen.queryByRole("button", { name: "Retry research request" }),
    ).toBeNull();
    expect(screen.queryByRole("button", { name: "Refresh ads" })).toBeNull();
  });
  it("keeps exact independent cancellation retry while a start response is still uncertain", async () => {
    const f = fixture();
    let finish: (value: unknown) => void = () => {};
    f.handlers.write = async (path) =>
      path.endsWith("/research-jobs")
        ? new Promise((resolve) => {
            finish = resolve;
          })
        : Promise.reject(
            new ApiError(
              "PROVIDER_UNAVAILABLE",
              "Cancellation response lost.",
              503,
            ),
          );
    await choose();
    fireEvent.click(screen.getByRole("button", { name: "Refresh ads" }));
    await waitFor(() => expect(f.calls).toHaveLength(1));
    f.data.radar = radar({
      status: "outcome_unknown",
      newestRefresh: {
        id: jobId,
        state: "running",
        reason: null,
        finishedAt: null,
        cancelRequested: false,
        unresolved: true,
        unknownCount: 1,
      },
      openRefreshes: [
        {
          id: jobId,
          state: "running",
          cancelRequested: false,
          unknownCount: 1,
          plannedCount: 2,
          completedCount: 0,
        },
      ],
    });
    fireEvent.click(screen.getByRole("button", { name: "Reload Radar" }));
    fireEvent.click(
      await screen.findByRole("button", { name: `Cancel research ${jobId}` }),
    );
    const retry = await screen.findByRole("button", {
      name: "Retry cancellation request",
    });
    expect(f.calls).toHaveLength(2);
    fireEvent.click(retry);
    await waitFor(() => expect(f.calls).toHaveLength(3));
    expect(f.calls[2]).toEqual(f.calls[1]);
    expect(f.calls[1]?.key).not.toBe(f.calls[0]?.key);
    await act(async () => finish({ id: jobId, state: "running" }));
    expect(
      f.calls.filter((call) => call.path.endsWith("/research-jobs")),
    ).toHaveLength(1);
  });
  it("loads the second canonical page and marks previous findings beside a failed latest refresh", async () => {
    const f = fixture();
    f.data.radar = radar({
      status: "failed_previous_results",
      resultJobId,
      resultState: "succeeded",
      deliveredCount: 101,
      unavailableCount: 99,
      pageCount: 2,
      newestRefresh: {
        id: jobId,
        state: "failed",
        reason: "provider_unavailable",
        finishedAt: "2026-12-16T11:00:00.000Z",
        cancelRequested: false,
        unresolved: false,
        unknownCount: 0,
      },
      observations: [finding("Earlier finding")],
    });
    fireEvent.click(screen.getByRole("button", { name: "Reload Radar" }));
    await screen.findByText("Earlier finding");
    expect(screen.getByText("Previous research findings")).toBeTruthy();
    f.handlers.readRadar = async (path) =>
      path.includes("page=2")
        ? radar({
            ...f.data.radar,
            page: 2,
            observations: [finding("Second-page finding")],
          })
        : structuredClone(f.data.radar);
    fireEvent.click(screen.getByRole("button", { name: "Next page" }));
    await screen.findByText("Second-page finding");
    expect(screen.queryByText("Earlier finding")).toBeNull();
    expect(screen.getByText(/Page 2 of 2/)).toBeTruthy();
  });
  it("keeps terminal and cancellation observations when a later snapshot regresses", async () => {
    const f = fixture();
    f.data.radar = radar({
      status: "observations",
      resultJobId: jobId,
      resultState: "succeeded",
      deliveredCount: 1,
      observations: [finding("Final finding")],
      newestRefresh: {
        id: jobId,
        state: "succeeded",
        reason: null,
        finishedAt: "2026-12-16T10:00:00.000Z",
        cancelRequested: true,
        unresolved: false,
        unknownCount: 0,
      },
    });
    fireEvent.click(screen.getByRole("button", { name: "Reload Radar" }));
    await screen.findByText("Final finding");
    f.data.radar = radar({
      status: "queued",
      newestRefresh: {
        id: jobId,
        state: "queued",
        reason: null,
        finishedAt: null,
        cancelRequested: false,
        unresolved: true,
        unknownCount: 0,
      },
      openRefreshes: [
        {
          id: jobId,
          state: "queued",
          cancelRequested: false,
          unknownCount: 0,
          plannedCount: 2,
          completedCount: 0,
        },
      ],
    });
    fireEvent.click(screen.getByRole("button", { name: "Reload Radar" }));
    await screen.findByText(
      "Research status advanced. Reload Radar for current findings.",
    );
    expect(
      screen.queryByRole("button", { name: `Cancel research ${jobId}` }),
    ).toBeNull();
    expect(screen.queryByText("2 active competitors · queued")).toBeNull();
    expect(screen.queryByText("Final finding")).toBeNull();
  });
  it("keeps unmapped targets disabled and distinguishes known zero from provider unknown", async () => {
    const f = fixture();
    f.data.competitors[0].metaPageId = "";
    f.data.radar = radar({
      status: "zero_results",
      resultJobId,
      resultState: "succeeded",
      deliveredCount: 0,
      newestRefresh: {
        id: resultJobId,
        state: "succeeded",
        reason: null,
        finishedAt: "2026-12-16T10:00:00.000Z",
        cancelRequested: false,
        unresolved: false,
        unknownCount: 0,
      },
    });
    fireEvent.click(screen.getByRole("button", { name: "Reload Radar" }));
    await screen.findByText("No ads returned");
    expect(screen.getByLabelText("Select Acme")).toHaveProperty(
      "disabled",
      true,
    );
    f.data.radar = radar({
      status: "outcome_unknown",
      newestRefresh: {
        id: jobId,
        state: "running",
        reason: null,
        finishedAt: null,
        cancelRequested: false,
        unresolved: true,
        unknownCount: 1,
      },
      openRefreshes: [
        {
          id: jobId,
          state: "running",
          cancelRequested: false,
          unknownCount: 1,
          plannedCount: 1,
          completedCount: 0,
        },
      ],
    });
    fireEvent.click(screen.getByRole("button", { name: "Reload Radar" }));
    await screen.findByText("Provider outcome is unknown");
    expect(screen.queryByText("No ads returned")).toBeNull();
  });
  it.each(["actor", "role"])(
    "clears a held command on %s changes within the same workspace",
    async (change) => {
      const f = fixture();
      let finish: (value: unknown) => void = () => {};
      f.handlers.write = () =>
        new Promise((resolve) => {
          finish = resolve;
        });
      await choose();
      fireEvent.click(screen.getByRole("button", { name: "Refresh ads" }));
      await waitFor(() => expect(f.calls).toHaveLength(1));
      workspace =
        change === "actor"
          ? { ...workspace, actor: { id: "actor-b" } }
          : {
              ...workspace,
              selectedWorkspace: {
                ...workspace.selectedWorkspace,
                role: "member",
              },
            };
      f.view.rerender(<RadarClient notify={f.notify} />);
      await act(async () => finish({ id: jobId, state: "queued" }));
      expect(f.notify).not.toHaveBeenCalled();
      expect(
        screen.queryByRole("button", { name: "Retry research request" }),
      ).toBeNull();
      expect(screen.queryByText("Research request accepted.")).toBeNull();
    },
  );
  it("withholds an older result when an independent competitor read observes a newer version", async () => {
    const f = fixture();
    f.data.radar = radar({
      status: "observations",
      resultJobId,
      resultState: "succeeded",
      deliveredCount: 1,
      observations: [finding("Old target excerpt")],
    });
    fireEvent.click(screen.getByRole("button", { name: "Reload Radar" }));
    await screen.findByText("Old target excerpt");
    f.data.competitors[0].version = 2;
    fireEvent.click(screen.getByRole("button", { name: "Reload Radar" }));
    await screen.findByText(
      "Competitor details changed. Reload Radar for current findings.",
    );
    expect(screen.queryByText("Old target excerpt")).toBeNull();
  });
  it("does not overlap automatic status reads while a prior poll is held", async () => {
    vi.useFakeTimers({ toFake: ["setInterval", "clearInterval", "Date"] });
    const f = fixture();
    f.data.radar = radar({
      status: "running",
      newestRefresh: {
        id: jobId,
        state: "running",
        reason: null,
        finishedAt: null,
        cancelRequested: false,
        unresolved: true,
        unknownCount: 0,
      },
      openRefreshes: [
        {
          id: jobId,
          state: "running",
          cancelRequested: false,
          unknownCount: 0,
          plannedCount: 2,
          completedCount: 0,
        },
      ],
    });
    fireEvent.click(screen.getByRole("button", { name: "Reload Radar" }));
    await screen.findByText("Research is running");
    const before = mocks.request.mock.calls.filter(([path]) =>
      String(path).includes("/radar"),
    ).length;
    const held: Array<(value: unknown) => void> = [];
    f.handlers.readRadar = () =>
      new Promise((resolve) => {
        held.push(resolve);
      });
    await act(async () => {
      await vi.advanceTimersByTimeAsync(9000);
    });
    expect(
      mocks.request.mock.calls.filter(([path]) =>
        String(path).includes("/radar"),
      ),
    ).toHaveLength(before + 1);
    await act(async () => {
      for (const resolve of held) resolve(structuredClone(f.data.radar));
    });
  });
  it("shows a newer current-version finding without substituting an older target name or selection", async () => {
    const f = fixture();
    await screen.findByLabelText("Select Acme");
    f.data.radar = radar({
      generation: 2,
      status: "observations",
      resultJobId,
      resultState: "succeeded",
      deliveredCount: 1,
      observations: [
        finding("New-version finding", {
          target_version: 2,
          current_target_version: 2,
        }),
      ],
    });
    fireEvent.click(screen.getByRole("button", { name: "Reload Radar" }));
    await screen.findByText("New-version finding");
    expect(
      screen.getByText(new RegExp(`Competitor ${ids[0]}.*target version 2`)),
    ).toBeTruthy();
    expect(screen.getByLabelText("Select Acme")).toHaveProperty(
      "disabled",
      true,
    );
    expect(f.calls).toHaveLength(0);
  });
});
