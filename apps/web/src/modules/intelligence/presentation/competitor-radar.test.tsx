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
function fixture(
  initialRead?: (path: string) => Promise<unknown>,
  version = 1,
) {
  const data = {
    radar: radar(),
    competitors: ids.map((id, index) => ({
      id,
      name: index ? "Beta" : "Acme",
      website: null,
      description: "",
      metaPageId: String(1000 + index),
      version,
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
      if (initialRead) return initialRead(_path);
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
  it("explains stale findings on mount, reload and remount after a failed refresh", async () => {
    const stale = radar({
      status: "observations",
      resultJobId,
      resultState: "succeeded",
      deliveredCount: 1,
      observations: [
        finding("Old excerpt", { stale: true, current_target_version: 2 }),
      ],
    });
    const f = fixture(async () => stale, 2);
    async function expectStale() {
      await screen.findByText("Findings are unavailable");
      expect(screen.getByText(/1 stale on this page/)).toBeTruthy();
      expect(screen.getByText(/1 unavailable · Page 1 of 1/)).toBeTruthy();
      expect(screen.queryByText("Old excerpt")).toBeNull();
      expect(screen.queryByText("No ads returned")).toBeNull();
    }
    await expectStale();
    fireEvent.click(screen.getByRole("button", { name: "Reload Radar" }));
    await expectStale();
    f.view.unmount();
    fixture(
      async () =>
        radar({
          ...stale,
          status: "failed_previous_results",
          newestRefresh: {
            id: jobId,
            state: "failed",
            unresolved: false,
            cancelRequested: false,
            unknownCount: 0,
          },
        }),
      2,
    );
    await expectStale();
    expect(screen.getByText("The latest refresh failed")).toBeTruthy();
    expect(screen.queryByText(/Previous research findings/i)).toBeNull();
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
    expect(screen.getByText(/2 unavailable · Page 1 of 1/)).toBeTruthy();
    expect(screen.getByText(/1 stale on this page/)).toBeTruthy();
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

const refreshButton = () => screen.getByRole("button", { name: "Refresh ads" });
it("blocks starts while the first Radar snapshot is held", async () => {
  let finish!: (value: unknown) => void;
  const f = fixture(
    () =>
      new Promise((resolve) => {
        finish = resolve;
      }),
  );
  await choose();
  expect(refreshButton()).toHaveProperty("disabled", true);
  fireEvent.click(refreshButton());
  expect(f.calls).toHaveLength(0);
  await act(async () => finish(radar()));
});
it.each(["held", "failed"])(
  "blocks new starts and stale empty facts during %s reload",
  async (mode) => {
    const f = fixture();
    await screen.findByText("Research has not started");
    let finish!: (value: unknown) => void;
    f.handlers.readRadar = () =>
      mode === "failed"
        ? Promise.reject(Error("Status unavailable"))
        : new Promise((resolve) => {
            finish = resolve;
          });
    fireEvent.click(screen.getByRole("button", { name: "Reload Radar" }));
    await choose();
    if (mode === "failed") await screen.findByText("Status unavailable");
    expect(refreshButton()).toHaveProperty("disabled", true);
    expect(screen.queryByText("Research has not started")).toBeNull();
    fireEvent.click(refreshButton());
    expect(f.calls).toHaveLength(0);
    if (mode === "held") await act(async () => finish(radar()));
  },
);
it.each(["held", "failed", "older"])(
  "retains accepted start admission fence through %s readback",
  async (mode) => {
    const f = fixture();
    await choose();
    let finish!: (value: unknown) => void;
    f.handlers.write = async () => ({ id: jobId, state: "queued" });
    f.handlers.readRadar = () =>
      mode === "failed"
        ? Promise.reject(Error("Status unavailable"))
        : mode === "older"
          ? Promise.resolve(radar())
          : new Promise((resolve) => {
              finish = resolve;
            });
    fireEvent.click(refreshButton());
    await screen.findByText("Research request accepted.");
    fireEvent.click(await screen.findByLabelText("Select Beta"));
    fireEvent.click(screen.getByLabelText("Use 1 Pilot research unit"));
    expect(refreshButton()).toHaveProperty("disabled", true);
    expect(screen.queryByText("Research has not started")).toBeNull();
    fireEvent.click(refreshButton());
    expect(f.calls).toHaveLength(1);
    if (mode === "held") await act(async () => finish(radar()));
  },
);
it("keeps a current AbortError command exactly retryable", async () => {
  const f = fixture();
  await choose();
  f.handlers.write = async () => {
    throw Object.assign(Error("Request interrupted"), { name: "AbortError" });
  };
  fireEvent.click(refreshButton());
  const retry = await screen.findByRole("button", {
    name: "Retry research request",
  });
  const original = f.calls[0];
  fireEvent.click(retry);
  await waitFor(() => expect(f.calls).toHaveLength(2));
  expect(f.calls[1]).toEqual(original);
});
it("withholds a delayed first finding for a target absent from the complete list", async () => {
  let finish!: (value: unknown) => void;
  const f = fixture(
    () =>
      new Promise((resolve) => {
        finish = resolve;
      }),
  );
  f.data.competitors.splice(0, 1);
  fireEvent.click(screen.getByRole("button", { name: "Reload Radar" }));
  await screen.findByLabelText("Select Beta");
  await act(async () =>
    finish(
      radar({
        status: "observations",
        resultJobId,
        resultState: "succeeded",
        deliveredCount: 1,
        observations: [finding("Archived first-load excerpt")],
      }),
    ),
  );
  expect(screen.queryByText("Archived first-load excerpt")).toBeNull();
});
it("clears changed-result continuation until a successful first page read", async () => {
  const f = fixture();
  f.data.radar = radar({
    status: "observations",
    resultJobId,
    resultState: "succeeded",
    deliveredCount: 101,
    pageCount: 2,
    observations: [finding()],
  });
  fireEvent.click(screen.getByRole("button", { name: "Reload Radar" }));
  await screen.findByText("A real observed ad");
  f.handlers.readRadar = async () => {
    throw new ApiError("CONFLICT", "Changed result", 409);
  };
  fireEvent.click(screen.getByRole("button", { name: "Next page" }));
  await screen.findByRole("button", { name: "Reload first page" });
  expect(screen.queryByText("A real observed ad")).toBeNull();
  expect(screen.queryByText(/Page 1 of 2/)).toBeNull();
  expect(screen.queryByRole("button", { name: "Next page" })).toBeNull();
});
it("withholds zero-result facts when their replacement read fails", async () => {
  const f = fixture();
  f.data.radar = radar({
    status: "zero_results",
    resultJobId,
    resultState: "succeeded",
    newestRefresh: {
      id: resultJobId,
      state: "succeeded",
      unresolved: false,
      unknownCount: 0,
      cancelRequested: false,
    },
  });
  fireEvent.click(screen.getByRole("button", { name: "Reload Radar" }));
  await screen.findByText("No ads returned");
  f.data.radarError = Error("Read unavailable");
  fireEvent.click(screen.getByRole("button", { name: "Reload Radar" }));
  await screen.findByText("Read unavailable");
  expect(screen.queryByText("No ads returned")).toBeNull();
});

it("keeps a post-acknowledgement snapshot when an older concurrent read returns later", async () => {
  const f = fixture();
  await choose();
  let finishWrite!: (value: unknown) => void;
  let finishOldRead!: (value: unknown) => void;
  f.handlers.write = () =>
    new Promise((resolve) => {
      finishWrite = resolve;
    });
  fireEvent.click(refreshButton());
  f.handlers.readRadar = () =>
    new Promise((resolve) => {
      finishOldRead = resolve;
    });
  fireEvent.click(screen.getByRole("button", { name: "Reload Radar" }));
  f.handlers.readRadar = async () =>
    radar({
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
          plannedCount: 1,
          completedCount: 0,
        },
      ],
    });
  await act(async () => finishWrite({ id: jobId, state: "queued" }));
  await screen.findByRole("button", { name: `Cancel research ${jobId}` });
  await act(async () => finishOldRead(radar()));
  expect(screen.queryByText("Research has not started")).toBeNull();
  expect(
    screen.getByRole("button", { name: `Cancel research ${jobId}` }),
  ).toBeTruthy();
  expect(refreshButton()).toHaveProperty("disabled", true);
  expect(f.calls).toHaveLength(1);
});
it("retains cancellation acknowledgement when readback fails", async () => {
  const f = fixture();
  f.data.radar = radar({
    status: "running",
    newestRefresh: {
      id: jobId,
      state: "running",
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
  const cancel = await screen.findByRole("button", {
    name: `Cancel research ${jobId}`,
  });
  f.data.radarError = Error("Cancellation status unavailable");
  fireEvent.click(cancel);
  await screen.findByText("Cancellation status unavailable");
  expect(
    screen.queryByRole("button", { name: `Cancel research ${jobId}` }),
  ).toBeNull();
  expect(screen.getAllByText(/Cancellation requested/).length).toBeGreaterThan(
    0,
  );
  expect(refreshButton()).toHaveProperty("disabled", true);
});
it("withholds findings until the first complete competitor list arrives", async () => {
  let finishTargets!: (value: unknown) => void;
  mocks.request.mockImplementation(async (path: string) => {
    if (path.endsWith("/competitors"))
      return new Promise((resolve) => {
        finishTargets = resolve;
      });
    if (path.endsWith("/capabilities"))
      return {
        research: {
          competitorAds: { available: true, unavailableReasons: [] },
        },
      };
    return radar({
      status: "observations",
      resultJobId,
      resultState: "succeeded",
      deliveredCount: 1,
      observations: [finding("Awaiting target agreement")],
    });
  });
  render(<RadarClient notify={vi.fn()} />);
  await waitFor(() => expect(finishTargets).toBeTypeOf("function"));
  await act(async () => {
    await Promise.resolve();
  });
  expect(screen.queryByText("Awaiting target agreement")).toBeNull();
  await act(async () =>
    finishTargets([
      { id: ids[0], name: "Acme", version: 1, metaPageId: "1000" },
    ]),
  );
  await screen.findByText("Awaiting target agreement");
});

async function supersededStart(detail: unknown) {
  const f = fixture();
  await choose();
  const original = mocks.request.getMockImplementation();
  if (!original) throw Error("Missing transport");
  mocks.request.mockImplementation((path: string, init?: RequestInit) => {
    if (
      !init?.method?.includes("POST") &&
      path.endsWith(`/research-jobs/${jobId}`)
    )
      return detail instanceof Error
        ? Promise.reject(detail)
        : Promise.resolve(detail);
    return original(path, init);
  });
  f.handlers.write = async () => ({ id: jobId, state: "queued" });
  f.handlers.readRadar = async () =>
    radar({
      status: "zero_results",
      resultJobId,
      resultState: "succeeded",
      newestRefresh: {
        id: resultJobId,
        state: "succeeded",
        cancelRequested: false,
        unresolved: false,
        unknownCount: 0,
      },
    });
  fireEvent.click(refreshButton());
  await screen.findByText("Research request accepted.");
  return f;
}
const terminalReceipt = () => ({
  id: jobId,
  type: "competitor_ads",
  state: "succeeded",
  billing_state: "settled",
  finished_at: "2026-12-16T11:00:00.000Z",
  pilotSource: false,
  cancelRequested: false,
});
function activeResearch(id = jobId, cancelRequested = false) {
  return {
    id,
    state: "running",
    cancelRequested,
    unknownCount: 0,
    plannedCount: 2,
    completedCount: 1,
  };
}
async function runningPair() {
  const f = fixture();
  f.data.radar = radar({
    status: "running",
    newestRefresh: {
      id: jobId,
      state: "running",
      cancelRequested: false,
      unresolved: true,
      unknownCount: 0,
    },
    openRefreshes: [activeResearch(), activeResearch(resultJobId)],
  });
  fireEvent.click(screen.getByRole("button", { name: "Reload Radar" }));
  const cancel = await screen.findByRole("button", {
    name: "Cancel research " + jobId,
  });
  return { f, cancel };
}
it.each([true, false])(
  "retires only an exact terminal job on failed status reload, cancelled=%s",
  async (cancelRequested) => {
    const { f, cancel } = await runningPair();
    f.handlers.write = async () => ({
      ...terminalReceipt(),
      state: cancelRequested ? "cancelled" : "succeeded",
      cancelRequested,
    });
    f.data.radarError = Error("Status went offline");
    fireEvent.click(cancel);
    await screen.findByText("Status went offline");
    expect(
      screen.queryByText(new RegExp("Research " + jobId + " · running")),
    ).toBeNull();
    expect(
      screen.queryByRole("button", { name: "Cancel research " + jobId }),
    ).toBeNull();
    expect(
      screen.getByRole("button", { name: "Cancel research " + resultJobId }),
    ).toBeTruthy();
    expect(f.calls).toHaveLength(1);
    expect(refreshButton()).toHaveProperty("disabled", true);
  },
);
it.each(["requested", "finished", "open"])(
  "reconciles a lost cancellation with current %s status for just that job",
  async (mode) => {
    const { f, cancel } = await runningPair();
    f.handlers.write = async () => {
      throw new ApiError("PROVIDER_UNAVAILABLE", "Cancellation lost", 503);
    };
    if (mode !== "open")
      f.data.radar = radar({
        generation: 3,
        status:
          mode === "finished" ? "cancelled_partial" : "cancellation_requested",
        newestRefresh: {
          id: jobId,
          state: mode === "finished" ? "cancelled" : "running",
          cancelRequested: true,
          unresolved: mode !== "finished",
          unknownCount: 0,
        },
        resultJobId: mode === "finished" ? jobId : null,
        resultState: mode === "finished" ? "partial" : null,
        resultCancelled: mode === "finished",
        openRefreshes:
          mode === "finished"
            ? [activeResearch(resultJobId)]
            : [activeResearch(jobId, true), activeResearch(resultJobId)],
      });
    fireEvent.click(cancel);
    await waitFor(() => expect(f.calls).toHaveLength(1));
    if (mode === "open") {
      fireEvent.click(
        await screen.findByRole("button", {
          name: "Retry cancellation request",
        }),
      );
      await waitFor(() => expect(f.calls).toHaveLength(2));
      expect(f.calls[0]).toEqual(f.calls[1]);
    } else {
      await waitFor(() =>
        expect(
          screen.queryByRole("button", { name: "Retry cancellation request" }),
        ).toBeNull(),
      );
      expect(
        screen.getByRole("button", { name: "Cancel research " + resultJobId }),
      ).toBeTruthy();
      expect(
        screen.queryByRole("button", { name: "Cancel research " + jobId }),
      ).toBeNull();
    }
  },
);
it.each(["cancelled", "succeeded", "unresolved"] as const)(
  "does not repeat an older job cancellation when current findings prove it %s",
  async (mode) => {
    const { f, cancel } = await runningPair();
    f.handlers.write = async () => {
      throw new ApiError(
        "PROVIDER_UNAVAILABLE",
        "Lost older cancellation",
        503,
      );
    };
    f.data.radar = radar({
      generation: 3,
      status: "running",
      newestRefresh: {
        id: resultJobId,
        state: "running",
        unresolved: true,
        cancelRequested: false,
        unknownCount: 0,
      },
      resultJobId: jobId,
      resultState: mode === "cancelled" ? "partial" : "succeeded",
      resultCancelled: mode === "cancelled",
      openRefreshes: [
        activeResearch(resultJobId),
        ...(mode === "unresolved" ? [activeResearch(jobId)] : []),
      ],
    });
    fireEvent.click(cancel);
    await screen.findByText("Lost older cancellation");
    await waitFor(() =>
      expect(screen.getByText(/active competitors · running$/)).toBeTruthy(),
    );
    expect(
      screen.getByRole("button", { name: "Cancel research " + resultJobId }),
    ).toBeTruthy();
    const retry = screen.queryByRole("button", {
      name: "Retry cancellation request",
    });
    expect(Boolean(retry)).toBe(mode === "unresolved");
    expect(f.calls).toHaveLength(1);
  },
);
it("retires a previously visible job on exact readback even if the following status read fails", async () => {
  const f = fixture();
  await choose();
  f.data.radar = radar({
    status: "running",
    newestRefresh: {
      id: jobId,
      state: "running",
      cancelRequested: false,
      unresolved: true,
      unknownCount: 0,
    },
    openRefreshes: [activeResearch()],
  });
  f.handlers.write = async () => {
    throw new ApiError("PROVIDER_UNAVAILABLE", "Lost request", 503);
  };
  fireEvent.click(refreshButton());
  const retry = await screen.findByRole("button", {
    name: "Retry research request",
  });
  await screen.findByRole("button", { name: "Cancel research " + jobId });
  const original = mocks.request.getMockImplementation();
  if (!original) throw Error("Expected transport");
  mocks.request.mockImplementation((path: string, init?: RequestInit) =>
    init?.method === "GET" && path.endsWith("/research-jobs/" + jobId)
      ? Promise.resolve(terminalReceipt())
      : original(path, init),
  );
  f.handlers.write = async () => ({
    id: jobId,
    type: "competitor_ads",
    deduplicated: true,
    state: "succeeded",
  });
  let reads = 0;
  f.handlers.readRadar = async () => {
    if (++reads > 1) throw Error("Recheck failed");
    return radar({
      status: "zero_results",
      resultJobId,
      resultState: "succeeded",
      newestRefresh: {
        id: resultJobId,
        state: "succeeded",
        cancelRequested: false,
        unresolved: false,
        unknownCount: 0,
      },
    });
  };
  fireEvent.click(retry);
  await screen.findByText("Recheck failed");
  expect(
    screen.queryByRole("button", { name: "Cancel research " + jobId }),
  ).toBeNull();
  expect(refreshButton()).toHaveProperty("disabled", true);
  expect(f.calls[1]).toEqual(f.calls[0]);
});
it("resolves a superseded accepted job by exact terminal receipt and then reconfirms Radar", async () => {
  const f = await supersededStart(terminalReceipt());
  await screen.findByText("No ads returned");
  const paths = mocks.request.mock.calls.map(([path]) => String(path));
  const detailIndex = paths.findIndex((path) =>
    path.endsWith(`/research-jobs/${jobId}`),
  );
  expect(detailIndex).toBeGreaterThan(0);
  expect(
    paths.slice(detailIndex + 1).some((path) => path.endsWith("/radar")),
  ).toBe(true);
  expect(
    paths.filter((path) => path.endsWith(`/research-jobs/${jobId}`)),
  ).toHaveLength(1);
  await choose();
  expect(refreshButton()).toHaveProperty("disabled", false);
  expect(f.calls).toHaveLength(1);
});
it.each([
  { id: resultJobId },
  { type: "customer_sources" },
  { state: "running" },
  { billing_state: "unknown" },
  { billing_state: "reserved" },
  { finished_at: null },
])(
  "keeps superseded acceptance blocked for an invalid or unresolved receipt %j",
  async (change) => {
    const f = await supersededStart({ ...terminalReceipt(), ...change });
    await screen.findByText(
      "The accepted research is awaiting resolution. Reload Radar.",
    );
    expect(refreshButton()).toHaveProperty("disabled", true);
    expect(f.calls).toHaveLength(1);
    expect(screen.queryByText("No ads returned")).toBeNull();
  },
);
it("keeps superseded acceptance blocked when its exact status read fails", async () => {
  const f = await supersededStart(Error("Exact status unavailable"));
  await screen.findByText("Exact status unavailable");
  expect(refreshButton()).toHaveProperty("disabled", true);
  expect(f.calls).toHaveLength(1);
});
it("does not read exact status when normal Radar readback includes the accepted job", async () => {
  const f = fixture();
  await choose();
  fireEvent.click(refreshButton());
  await screen.findByRole("button", { name: `Cancel research ${jobId}` });
  expect(
    mocks.request.mock.calls.some(
      ([path, init]) =>
        String(path).endsWith(`/research-jobs/${jobId}`) &&
        init?.method !== "POST",
    ),
  ).toBe(false);
  expect(f.calls).toHaveLength(1);
});

it.each(["held", "failed", "regressed", "older"])(
  "requires authoritative Radar reconfirmation after an exact terminal receipt when it is %s",
  async (mode) => {
    const f = fixture();
    await choose();
    const original = mocks.request.getMockImplementation();
    if (!original) throw Error("Missing transport");
    mocks.request.mockImplementation((path: string, init?: RequestInit) =>
      !init?.method?.includes("POST") &&
      path.endsWith(`/research-jobs/${jobId}`)
        ? Promise.resolve(terminalReceipt())
        : original(path, init),
    );
    let reads = 0;
    let finish!: (value: unknown) => void;
    f.handlers.write = async () => ({ id: jobId, state: "queued" });
    f.handlers.readRadar = () => {
      if (++reads === 1) return Promise.resolve(radar());
      if (mode === "failed")
        return Promise.reject(Error("Reconfirmation unavailable"));
      if (mode === "older") return Promise.resolve(radar());
      if (mode === "regressed")
        return Promise.resolve(
          radar({
            status: "queued",
            newestRefresh: {
              id: jobId,
              state: "queued",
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
                plannedCount: 1,
                completedCount: 0,
              },
            ],
          }),
        );
      return new Promise((resolve) => {
        finish = resolve;
      });
    };
    fireEvent.click(refreshButton());
    if (mode === "held")
      await waitFor(() => expect(finish).toBeTypeOf("function"));
    else
      await screen.findByText(
        mode === "failed"
          ? "Reconfirmation unavailable"
          : mode === "older"
            ? "The accepted research is awaiting current status. Reload Radar."
            : "Research status advanced. Reload Radar for current findings.",
      );
    expect(refreshButton()).toHaveProperty("disabled", true);
    expect(f.calls).toHaveLength(1);
    expect(
      screen.queryByRole("button", { name: `Cancel research ${jobId}` }),
    ).toBeNull();
    if (mode === "held") await act(async () => finish(radar()));
  },
);
it("discards exact accepted-job detail when a newer Radar read supersedes it", async () => {
  const f = fixture();
  await choose();
  const original = mocks.request.getMockImplementation();
  if (!original) throw Error("Missing transport");
  let finish!: (value: unknown) => void;
  let detailReads = 0;
  mocks.request.mockImplementation((path: string, init?: RequestInit) => {
    if (
      !init?.method?.includes("POST") &&
      path.endsWith(`/research-jobs/${jobId}`)
    ) {
      if (++detailReads === 1)
        return new Promise((resolve) => {
          finish = resolve;
        });
      return Promise.resolve({
        ...terminalReceipt(),
        state: "running",
        billing_state: "unknown",
      });
    }
    return original(path, init);
  });
  f.handlers.write = async () => ({ id: jobId, state: "queued" });
  f.handlers.readRadar = async () => radar();
  fireEvent.click(refreshButton());
  await waitFor(() => expect(finish).toBeTypeOf("function"));
  fireEvent.click(screen.getByRole("button", { name: "Reload Radar" }));
  await screen.findByText(
    "The accepted research is awaiting resolution. Reload Radar.",
  );
  const radarReads = () =>
    mocks.request.mock.calls.filter(([path]) => String(path).endsWith("/radar"))
      .length;
  const before = radarReads();
  await act(async () => finish(terminalReceipt()));
  expect(radarReads()).toBe(before);
  expect(refreshButton()).toHaveProperty("disabled", true);
  expect(screen.queryByText("Research has not started")).toBeNull();
});
it("discards a late exact terminal receipt after the owner scope changes", async () => {
  const f = fixture();
  await choose();
  const original = mocks.request.getMockImplementation();
  if (!original) throw Error("Missing transport");
  let finish!: (value: unknown) => void;
  mocks.request.mockImplementation((path: string, init?: RequestInit) =>
    !init?.method?.includes("POST") && path.endsWith(`/research-jobs/${jobId}`)
      ? new Promise((resolve) => {
          finish = resolve;
        })
      : original(path, init),
  );
  f.handlers.write = async () => ({ id: jobId, state: "queued" });
  f.handlers.readRadar = async () => radar();
  fireEvent.click(refreshButton());
  await waitFor(() => expect(finish).toBeTypeOf("function"));
  workspace = { ...workspace, actor: { id: "actor-b" } };
  f.view.rerender(<RadarClient notify={f.notify} />);
  await screen.findByText("Research has not started");
  await screen.findByLabelText("Select Acme");
  const before = mocks.request.mock.calls.length;
  await act(async () => finish(terminalReceipt()));
  expect(mocks.request.mock.calls).toHaveLength(before);
  expect(screen.queryByText("Research request accepted.")).toBeNull();
});
