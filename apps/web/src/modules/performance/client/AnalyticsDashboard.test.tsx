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
import { AnalyticsDashboard } from "./AnalyticsDashboard";
import type { AnalyticsSummary } from "./api";

const fixture = vi.hoisted(() => ({
  workspace: {
    status: "ready",
    actor: { id: "actor-a" },
    selectedWorkspace: { id: "workspace-a" },
    generation: 1,
  },
  request: vi.fn(),
}));
vi.mock("@/components/providers/workspace-provider", () => ({
  useWorkspace: () => fixture.workspace,
}));
vi.mock("./api", async (original) => ({
  ...(await original<object>()),
  usePerformanceRequest: () => fixture.request,
}));
const decisionId = "10000000-0000-4000-8000-000000000001";
const acknowledgementId = "20000000-0000-4000-8000-000000000002";
const campaignId = "30000000-0000-4000-8000-000000000003";
function decision(overrides: Record<string, unknown> = {}) {
  return {
    id: decisionId,
    state: "proposed",
    version: 1,
    learning_id: "learning-a",
    learning_query: {
      platform: "youtube",
      dimension: "campaignId",
      label: "Real measured recommendation",
    },
    learning_status: "ready",
    numerator: "100",
    denominator: "1000",
    acknowledgment_id: null,
    handoff_status: null,
    planningCampaignId: null,
    ...overrides,
  };
}
const summary: AnalyticsSummary = {
  range: { from: "2026-12-01T00:00:00Z", to: "2026-12-11T00:00:00Z" },
  totals: [],
  currencyTotals: [],
  coverage: [],
  freshness: "current",
  completeness: "complete",
  series: [],
  sources: [],
};
function reads(decisions: () => unknown[]) {
  return (path: string, init?: RequestInit): Promise<unknown> => {
    if (init?.method) throw Error("unexpected_mutation");
    if (path.includes("/analytics?")) return Promise.resolve(summary);
    if (path.endsWith("/decisions")) return Promise.resolve(decisions());
    return Promise.resolve([]);
  };
}
function deferred<T>() {
  let resolve!: (value: T) => void;
  let reject!: (error: Error) => void;
  const promise = new Promise<T>((yes, no) => {
    resolve = yes;
    reject = no;
  });
  return { promise, resolve, reject };
}
beforeEach(() => {
  fixture.workspace = {
    status: "ready",
    actor: { id: "actor-a" },
    selectedWorkspace: { id: "workspace-a" },
    generation: 1,
  };
  fixture.request.mockReset();
});
afterEach(cleanup);

describe("Performance Planning draft destination", () => {
  it("opens the actual Planning campaign after accepting and reloading the decision in the same scope", async () => {
    let stored = decision();
    const read = reads(() => [stored]);
    fixture.request.mockImplementation((path: string, init?: RequestInit) => {
      if (init?.method === "PATCH") {
        expect(JSON.parse(String(init.body))).toEqual({
          state: "accepted",
          expectedVersion: 1,
        });
        stored = decision({
          state: "handed_off",
          handoff_status: "acknowledged",
          version: 2,
          acknowledgment_id: acknowledgementId,
          planningCampaignId: campaignId,
        });
        return Promise.resolve(stored);
      }
      return read(path, init);
    });
    const view = render(<AnalyticsDashboard />);
    fireEvent.click(await screen.findByRole("button", { name: "Accept" }));
    const link = await screen.findByRole("link", { name: "Open draft" });
    expect(link.getAttribute("href")).toBe(`/strategy/campaign/${campaignId}`);
    expect(link.getAttribute("href")).not.toContain(acknowledgementId);
    expect(
      fixture.request.mock.calls.filter(
        ([path, init]) => path.endsWith("/decisions") && !init?.method,
      ),
    ).toHaveLength(2);
    view.unmount();
    render(<AnalyticsDashboard />);
    expect(
      (await screen.findByRole("link", { name: "Open draft" })).getAttribute(
        "href",
      ),
    ).toBe(`/strategy/campaign/${campaignId}`);
    expect(
      fixture.request.mock.calls.filter(([, init]) => init?.method === "PATCH"),
    ).toHaveLength(1);
  });
  it.each([
    { state: "proposed", planningCampaignId: campaignId },
    {
      state: "accepted",
      planningCampaignId: campaignId,
      handoff_status: "pending",
    },
    { state: "blocked", planningCampaignId: campaignId },
    { state: "dismissed", planningCampaignId: campaignId },
    {
      state: "accepted",
      planningCampaignId: null,
      acknowledgment_id: acknowledgementId,
    },
    {
      state: "accepted",
      planningCampaignId: undefined,
      acknowledgment_id: acknowledgementId,
    },
    {
      state: "handed_off",
      planningCampaignId: null,
      handoff_status: "acknowledged",
      acknowledgment_id: acknowledgementId,
    },
    {
      state: "handed_off",
      planningCampaignId: undefined,
      handoff_status: "acknowledged",
      acknowledgment_id: acknowledgementId,
    },
  ])(
    "does not invent a destination for $state without a handed-off mapped campaign",
    async (overrides) => {
      fixture.request.mockImplementation(reads(() => [decision(overrides)]));
      render(<AnalyticsDashboard />);
      await screen.findByText(/Real measured recommendation/);
      expect(screen.queryByRole("link", { name: "Open draft" })).toBeNull();
    },
  );

  it("retains a denied acceptance as a proposal without inventing a draft link", async () => {
    const read = reads(() => [decision()]);
    fixture.request.mockImplementation((path: string, init?: RequestInit) =>
      init?.method === "PATCH"
        ? Promise.reject(new Error("Owner access required."))
        : read(path, init),
    );
    render(<AnalyticsDashboard />);
    fireEvent.click(await screen.findByRole("button", { name: "Accept" }));
    await screen.findByText("Owner access required.");
    expect(screen.queryByRole("link", { name: "Open draft" })).toBeNull();
    expect(screen.getByRole("button", { name: "Accept" })).toBeTruthy();
  });

  it.each(["success", "failure"] as const)(
    "ignores delayed acceptance %s after workspace switch",
    async (outcome) => {
      const mutation = deferred<unknown>();
      fixture.request.mockImplementation((path: string, init?: RequestInit) =>
        init?.method === "PATCH"
          ? mutation.promise
          : reads(() =>
              fixture.workspace.selectedWorkspace.id === "workspace-a"
                ? [decision()]
                : [],
            )(path, init),
      );
      const view = render(<AnalyticsDashboard />);
      fireEvent.click(await screen.findByRole("button", { name: "Accept" }));
      fixture.workspace = {
        ...fixture.workspace,
        selectedWorkspace: { id: "workspace-b" },
        generation: 2,
      };
      view.rerender(<AnalyticsDashboard />);
      await screen.findByText("No proposals.");
      await act(async () =>
        outcome === "success"
          ? mutation.resolve(
              decision({
                state: "handed_off",
                handoff_status: "acknowledged",
                acknowledgment_id: acknowledgementId,
                planningCampaignId: campaignId,
              }),
            )
          : mutation.reject(new Error("Old workspace failure")),
      );
      expect(screen.queryByRole("link", { name: "Open draft" })).toBeNull();
      expect(screen.queryByText("Recommendation acknowledged.")).toBeNull();
      expect(screen.queryByText("Old workspace failure")).toBeNull();
      expect(
        fixture.request.mock.calls.filter(
          ([path, init]) => path.endsWith("/decisions") && !init?.method,
        ),
      ).toHaveLength(2);
    },
  );

  it("hides a prior workspace destination and ignores a delayed handed-off decision read", async () => {
    const pending = deferred<unknown[]>();
    const handedOff = decision({
      state: "handed_off",
      handoff_status: "acknowledged",
      acknowledgment_id: acknowledgementId,
      planningCampaignId: campaignId,
    });
    let decisionReads = 0;
    fixture.request.mockImplementation((path: string, init?: RequestInit) => {
      if (path.endsWith("/decisions")) {
        decisionReads++;
        if (decisionReads === 1) return Promise.resolve([handedOff]);
        if (decisionReads === 2) return pending.promise;
        return Promise.resolve([]);
      }
      return reads(() => [])(path, init);
    });
    const view = render(<AnalyticsDashboard />);
    await screen.findByRole("link", { name: "Open draft" });
    fireEvent.click(screen.getByRole("button", { name: "Refresh" }));
    await waitFor(() => expect(decisionReads).toBe(2));
    fixture.workspace = {
      ...fixture.workspace,
      selectedWorkspace: { id: "workspace-b" },
      generation: 2,
    };
    view.rerender(<AnalyticsDashboard />);
    expect(screen.queryByRole("link", { name: "Open draft" })).toBeNull();
    await screen.findByText("No proposals.");
    await act(async () => pending.resolve([handedOff]));
    expect(screen.queryByRole("link", { name: "Open draft" })).toBeNull();
  });
});

it.each(["stale", "insufficient"])(
  "withholds acceptance of %s proposed learning while retaining dismissal",
  async (status) => {
    let stored = decision({ learning_status: status });
    const read = reads(() => [stored]);
    fixture.request.mockImplementation((path, init) => {
      if (init?.method === "PATCH") {
        expect(JSON.parse(String(init.body))).toEqual({
          state: "dismissed",
          expectedVersion: 1,
        });
        stored = decision({
          state: "dismissed",
          version: 2,
          learning_status: status,
        });
        return Promise.resolve(stored);
      }
      return read(path, init);
    });
    render(<AnalyticsDashboard />);
    await screen.findByRole("button", { name: "Dismiss" });
    expect(screen.queryByRole("button", { name: "Accept" })).toBeNull();
    fireEvent.click(screen.getByRole("button", { name: "Dismiss" }));
    await screen.findByText("Proposal dismissed.");
  },
);

it("does not label an ineligible recorded candidate as a current winner or offer a proposal", async () => {
  const read = reads(() => []);
  fixture.request.mockImplementation((path, init) =>
    path.endsWith("/learnings") && !init?.method
      ? Promise.resolve([
          {
            id: "old-tie",
            status: "insufficient",
            canonical_query: {
              platform: "youtube",
              dimension: "campaignId",
              winner: "a",
            },
            numerator: "20",
            denominator: "1000",
          },
        ])
      : read(path, init),
  );
  render(<AnalyticsDashboard />);
  await screen.findByText(/Winner none/);
  expect(
    screen.queryByRole("button", { name: "Propose to Planning" }),
  ).toBeNull();
});
