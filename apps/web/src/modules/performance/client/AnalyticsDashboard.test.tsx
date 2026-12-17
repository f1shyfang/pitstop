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
vi.mock("@clerk/nextjs", () => ({
  useAuth: () => ({
    isLoaded: true,
    isSignedIn: true,
    sessionId: "controlled-dashboard-session",
    userId: "controlled-dashboard-user",
  }),
}));
vi.mock("@/components/providers/workspace-provider", () => ({
  useWorkspace: () => ({
    ...fixture.workspace,
    current: () => fixture.workspace,
  }),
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

it.each([
  ["queued", "Planning handoff is queued."],
  ["running", "Planning handoff is in progress."],
])(
  "shows accepted %s handoff without guessing a draft or accepting again",
  async (handoff, text) => {
    fixture.request.mockImplementation(
      reads(() => [
        decision({
          state: "accepted",
          handoff_status: handoff,
          acknowledgment_id: acknowledgementId,
        }),
      ]),
    );
    render(<AnalyticsDashboard />);
    await screen.findByText(text);
    expect(
      screen.getByRole("button", { name: "Refresh handoff status" }),
    ).toBeTruthy();
    expect(screen.queryByRole("button", { name: "Accept" })).toBeNull();
    expect(screen.queryByRole("link", { name: "Open draft" })).toBeNull();
  },
);
it("explains a blocked handoff with safe source-configuration copy", async () => {
  fixture.request.mockImplementation(
    reads(() => [
      decision({
        state: "blocked",
        learning_status: "stale",
        handoff_status: "blocked",
        sanitized_error: "source_configuration_changed",
      }),
    ]),
  );
  render(<AnalyticsDashboard />);
  await screen.findByText(/metric source configuration changed/);
  expect(screen.queryByText("source_configuration_changed")).toBeNull();
  expect(screen.queryByRole("button", { name: "Accept" })).toBeNull();
});
it("keeps stale accepted learning blocked and does not echo arbitrary handoff errors", async () => {
  fixture.request.mockImplementation(
    reads(() => [
      decision({
        state: "blocked",
        learning_status: "stale",
        handoff_status: "queued",
        sanitized_error: "private SQL detail token abc123",
      }),
    ]),
  );
  render(<AnalyticsDashboard />);
  await screen.findByText(/learning evidence is no longer ready/);
  expect(screen.queryByText(/private SQL detail/)).toBeNull();
  expect(screen.queryByRole("button", { name: "Accept" })).toBeNull();
  expect(screen.queryByRole("link", { name: "Open draft" })).toBeNull();
});
it("refreshes only decision readback and opens the exact later acknowledged destination", async () => {
  let stored = decision({ state: "accepted", handoff_status: "queued" });
  fixture.request.mockImplementation(reads(() => [stored]));
  render(<AnalyticsDashboard />);
  await screen.findByText("Planning handoff is queued.");
  const before = fixture.request.mock.calls.length;
  stored = decision({
    state: "handed_off",
    version: 2,
    handoff_status: "acknowledged",
    acknowledgment_id: acknowledgementId,
    planningCampaignId: campaignId,
  });
  fireEvent.click(
    screen.getByRole("button", { name: "Refresh handoff status" }),
  );
  const link = await screen.findByRole("link", { name: "Open draft" });
  expect(link.getAttribute("href")).toBe(`/strategy/campaign/${campaignId}`);
  expect(fixture.request.mock.calls.slice(before)).toHaveLength(1);
  expect(fixture.request.mock.calls.slice(before)[0]?.[0]).toBe(
    "/api/workspaces/:workspaceId/performance/decisions",
  );
  expect(fixture.request.mock.calls.some(([, init]) => init?.method)).toBe(
    false,
  );
});
it("preserves a genuine historical link and reports a safe read-only status error", async () => {
  const stored = decision({
    state: "handed_off",
    learning_status: "stale",
    handoff_status: "acknowledged",
    acknowledgment_id: acknowledgementId,
    planningCampaignId: campaignId,
  });
  let fail = false;
  fixture.request.mockImplementation((path, init) =>
    path.endsWith("/decisions") && fail
      ? Promise.reject(Error("private database implementation detail"))
      : reads(() => [stored])(path, init),
  );
  render(<AnalyticsDashboard />);
  await screen.findByRole("link", { name: "Open draft" });
  fail = true;
  fireEvent.click(
    screen.getByRole("button", { name: "Refresh handoff status" }),
  );
  await screen.findByText(
    "Planning handoff status could not be refreshed. Try again.",
  );
  expect(
    screen.getByRole("link", { name: "Open draft" }).getAttribute("href"),
  ).toBe(`/strategy/campaign/${campaignId}`);
  expect(screen.queryByText(/private database/)).toBeNull();
  expect(fixture.request.mock.calls.some(([, init]) => init?.method)).toBe(
    false,
  );
});

it.each([
  ["actor", "success"],
  ["actor", "failure"],
  ["workspace", "success"],
  ["workspace", "failure"],
  ["session", "success"],
  ["session", "failure"],
] as const)(
  "ignores handoff status %s scope change with late %s",
  async (change, outcome) => {
    const pending = deferred<unknown[]>();
    let count = 0;
    fixture.request.mockImplementation((path, init) => {
      if (path.endsWith("/decisions")) {
        count++;
        return count === 1
          ? Promise.resolve([
              decision({ state: "accepted", handoff_status: "queued" }),
            ])
          : count === 2
            ? pending.promise
            : Promise.resolve([]);
      }
      return reads(() => [])(path, init);
    });
    const view = render(<AnalyticsDashboard />);
    await screen.findByText("Planning handoff is queued.");
    fireEvent.click(
      screen.getByRole("button", { name: "Refresh handoff status" }),
    );
    fixture.workspace = {
      ...fixture.workspace,
      ...(change === "actor"
        ? { actor: { id: "actor-b" } }
        : change === "workspace"
          ? { selectedWorkspace: { id: "workspace-b" } }
          : { generation: 2 }),
    };
    view.rerender(<AnalyticsDashboard />);
    await screen.findByText("No proposals.");
    await act(async () => {
      if (outcome === "success")
        pending.resolve([
          decision({ state: "handed_off", planningCampaignId: campaignId }),
        ]);
      else pending.reject(Error("private old-scope failure"));
    });
    expect(screen.queryByRole("link", { name: "Open draft" })).toBeNull();
    expect(screen.queryByText(/could not be refreshed/)).toBeNull();
  },
);
it("checks authoritative workspace state before a status request even before rerender", async () => {
  fixture.request.mockImplementation(
    reads(() => [decision({ state: "accepted", handoff_status: "queued" })]),
  );
  render(<AnalyticsDashboard />);
  await screen.findByText("Planning handoff is queued.");
  const count = fixture.request.mock.calls.length;
  fixture.workspace = { ...fixture.workspace, generation: 2 };
  fireEvent.click(
    screen.getByRole("button", { name: "Refresh handoff status" }),
  );
  expect(fixture.request.mock.calls).toHaveLength(count);
});
it("keeps newer status readback when an earlier dashboard read completes", async () => {
  const old = deferred<unknown[]>();
  let count = 0;
  fixture.request.mockImplementation((path, init) => {
    if (path.endsWith("/decisions"))
      return ++count === 1
        ? old.promise
        : Promise.resolve([
            decision({ state: "handed_off", planningCampaignId: campaignId }),
          ]);
    return reads(() => [])(path, init);
  });
  render(<AnalyticsDashboard />);
  fireEvent.click(
    screen.getByRole("button", { name: "Refresh handoff status" }),
  );
  await screen.findByRole("link", { name: "Open draft" });
  await act(async () =>
    old.resolve([decision({ state: "accepted", handoff_status: "queued" })]),
  );
  expect(
    screen.getByRole("link", { name: "Open draft" }).getAttribute("href"),
  ).toBe(`/strategy/campaign/${campaignId}`);
  expect(screen.queryByText("Planning handoff is queued.")).toBeNull();
});
it("retries failed status readback without mutations and serializes repeated clicks", async () => {
  const pending = deferred<unknown[]>();
  let count = 0;
  fixture.request.mockImplementation((path, init) => {
    if (path.endsWith("/decisions")) {
      count++;
      if (count === 1)
        return Promise.resolve([
          decision({ state: "accepted", handoff_status: "queued" }),
        ]);
      if (count === 2) return Promise.reject(Error("private transport error"));
      return pending.promise;
    }
    return reads(() => [])(path, init);
  });
  render(<AnalyticsDashboard />);
  await screen.findByText("Planning handoff is queued.");
  fireEvent.click(
    screen.getByRole("button", { name: "Refresh handoff status" }),
  );
  await screen.findByText(
    "Planning handoff status could not be refreshed. Try again.",
  );
  const retry = screen.getByRole("button", { name: "Refresh handoff status" });
  act(() => {
    fireEvent.click(retry);
    fireEvent.click(retry);
  });
  expect(count).toBe(3);
  await act(async () =>
    pending.resolve([
      decision({ state: "accepted", handoff_status: "running" }),
    ]),
  );
  await screen.findByText("Planning handoff is in progress.");
  expect(screen.queryByText(/could not be refreshed/)).toBeNull();
  expect(screen.queryByText(/private transport/)).toBeNull();
  expect(fixture.request.mock.calls.some(([, init]) => init?.method)).toBe(
    false,
  );
});
it("can read handoff status independently when the initial analytics request failed", async () => {
  fixture.request.mockImplementation((path, init) =>
    path.includes("/analytics?")
      ? Promise.reject(Error("private analytics failure"))
      : reads(() => [
          decision({ state: "accepted", handoff_status: "queued" }),
        ])(path, init),
  );
  render(<AnalyticsDashboard />);
  await screen.findByText("Analytics could not be loaded. Try refreshing.");
  fireEvent.click(
    screen.getByRole("button", { name: "Refresh handoff status" }),
  );
  await screen.findByText("Planning handoff is queued.");
  expect(screen.queryByText(/private analytics/)).toBeNull();
  expect(fixture.request.mock.calls.some(([, init]) => init?.method)).toBe(
    false,
  );
});

it("shows generic blocked status for an unknown server reason without exposing it", async () => {
  fixture.request.mockImplementation(
    reads(() => [
      decision({
        state: "accepted",
        handoff_status: "blocked",
        sanitized_error: "internal_secret_reason",
      }),
    ]),
  );
  render(<AnalyticsDashboard />);
  await screen.findByText(/Current evidence or workspace access needs review/);
  expect(screen.queryByText(/internal_secret/)).toBeNull();
  expect(screen.queryByRole("button", { name: "Accept" })).toBeNull();
  expect(screen.queryByRole("link", { name: "Open draft" })).toBeNull();
});

const pendingDraft = (overrides: Record<string, unknown> = {}) =>
  decision({
    state: "accepted",
    version: 2,
    handoff_status: "queued",
    handoffRecovery: {
      review: "a".repeat(64),
      objectiveText: "Review our observed campaign performance.",
    },
    ...overrides,
  });
const recoveryWrites = () =>
  fixture.request.mock.calls.filter(([, init]) => init?.method === "PATCH");
it("requires an owner to review the pending draft and confirms only the exact displayed recovery", async () => {
  Object.assign(fixture.workspace.selectedWorkspace, { role: "owner" });
  let item = pendingDraft();
  const read = reads(() => [item]);
  fixture.request.mockImplementation((path, init) => {
    if (init?.method === "PATCH") {
      item = decision({
        state: "handed_off",
        version: 3,
        handoff_status: "acknowledged",
        planningCampaignId: campaignId,
      });
      return Promise.resolve(item);
    }
    return read(path, init);
  });
  render(<AnalyticsDashboard />);
  fireEvent.click(
    await screen.findByRole("button", { name: "Review pending draft" }),
  );
  expect(
    screen.getByText("Review our observed campaign performance."),
  ).toBeTruthy();
  expect(screen.getByText(/one Planning campaign slot/)).toBeTruthy();
  fireEvent.click(screen.getByRole("button", { name: "Cancel review" }));
  expect(recoveryWrites()).toHaveLength(0);
  fireEvent.click(screen.getByRole("button", { name: "Review pending draft" }));
  const confirm = screen.getByRole("button", {
    name: "Confirm Planning handoff",
  });
  fireEvent.click(confirm);
  fireEvent.click(confirm);
  const open = await screen.findByRole("link", { name: "Open draft" });
  expect(open.getAttribute("href")).toBe(`/strategy/campaign/${campaignId}`);
  expect(recoveryWrites()).toHaveLength(1);
  expect(JSON.parse(recoveryWrites()[0][1].body)).toEqual({
    state: "resume",
    expectedVersion: 2,
    review: "a".repeat(64),
  });
});
it("withdraws a superseded recovery review instead of confirming the changed command", async () => {
  Object.assign(fixture.workspace.selectedWorkspace, { role: "owner" });
  let item = pendingDraft();
  fixture.request.mockImplementation(reads(() => [item]));
  render(<AnalyticsDashboard />);
  fireEvent.click(
    await screen.findByRole("button", { name: "Review pending draft" }),
  );
  item = pendingDraft({
    handoffRecovery: {
      review: "b".repeat(64),
      objectiveText: "Updated objective.",
    },
  });
  fireEvent.click(
    screen.getByRole("button", { name: "Refresh handoff status" }),
  );
  await screen.findByRole("button", { name: "Review pending draft" });
  expect(
    screen.queryByRole("button", { name: "Confirm Planning handoff" }),
  ).toBeNull();
  expect(recoveryWrites()).toHaveLength(0);
});
it("rechecks a lost confirmation through a read without a second write", async () => {
  Object.assign(fixture.workspace.selectedWorkspace, { role: "owner" });
  let item = pendingDraft();
  const read = reads(() => [item]);
  fixture.request.mockImplementation((path, init) => {
    if (init?.method === "PATCH") {
      item = decision({
        state: "handed_off",
        version: 3,
        handoff_status: "acknowledged",
        planningCampaignId: campaignId,
      });
      throw Error("Private transport detail");
    }
    return read(path, init);
  });
  render(<AnalyticsDashboard />);
  fireEvent.click(
    await screen.findByRole("button", { name: "Review pending draft" }),
  );
  fireEvent.click(
    screen.getByRole("button", { name: "Confirm Planning handoff" }),
  );
  await screen.findByText(/could not be confirmed/i);
  expect(screen.queryByText(/Private transport/)).toBeNull();
  expect(
    screen.queryByRole("button", { name: "Confirm Planning handoff" }),
  ).toBeNull();
  expect(
    screen.queryByRole("button", { name: "Review pending draft" }),
  ).toBeNull();
  fireEvent.click(
    screen.getByRole("button", { name: "Refresh handoff status" }),
  );
  await screen.findByRole("link", { name: "Open draft" });
  expect(recoveryWrites()).toHaveLength(1);
});
it.each(["role", "workspace", "generation"] as const)(
  "checks the current %s before attempting a handoff even before rerender",
  async (change) => {
    Object.assign(fixture.workspace.selectedWorkspace, { role: "owner" });
    fixture.request.mockImplementation(reads(() => [pendingDraft()]));
    render(<AnalyticsDashboard />);
    fireEvent.click(
      await screen.findByRole("button", { name: "Review pending draft" }),
    );
    if (change === "role")
      Object.assign(fixture.workspace.selectedWorkspace, { role: "member" });
    if (change === "workspace")
      fixture.workspace.selectedWorkspace.id = "workspace-b";
    if (change === "generation") fixture.workspace.generation++;
    fireEvent.click(
      screen.getByRole("button", { name: "Confirm Planning handoff" }),
    );
    expect(recoveryWrites()).toHaveLength(0);
  },
);
it.each(["member", "malformed", "stale", "acknowledged", "blocked"] as const)(
  "does not offer recovery for a %s decision",
  async (condition) => {
    Object.assign(fixture.workspace.selectedWorkspace, {
      role: condition === "member" ? "member" : "owner",
    });
    const item = pendingDraft(
      condition === "malformed"
        ? { handoffRecovery: { review: "invalid", objectiveText: "No" } }
        : condition === "stale"
          ? { learning_status: "stale" }
          : condition === "acknowledged"
            ? { acknowledgment_id: acknowledgementId }
            : condition === "blocked"
              ? { handoff_status: "blocked" }
              : {},
    );
    fixture.request.mockImplementation(reads(() => [item]));
    render(<AnalyticsDashboard />);
    await screen.findByText(/accepted ·/);
    expect(
      screen.queryByRole("button", { name: "Review pending draft" }),
    ).toBeNull();
    expect(recoveryWrites()).toHaveLength(0);
  },
);

const completedDraft = () =>
  decision({
    state: "handed_off",
    version: 3,
    handoff_status: "acknowledged",
    planningCampaignId: campaignId,
  });
function controlledDecisionWrite(initial = pendingDraft()) {
  Object.assign(fixture.workspace.selectedWorkspace, { role: "owner" });
  const patch = deferred<unknown>();
  let stored = initial;
  let nextRead: ReturnType<typeof deferred<unknown[]>> | null = null;
  const read = reads(() => [stored]);
  fixture.request.mockImplementation((path, init) => {
    if (init?.method === "PATCH") return patch.promise;
    if (path.endsWith("/decisions") && nextRead) {
      const held = nextRead;
      nextRead = null;
      return held.promise;
    }
    return read(path, init);
  });
  render(<AnalyticsDashboard />);
  return {
    patch,
    commit: () => {
      stored = completedDraft();
    },
    hold: () => {
      const held = deferred<unknown[]>();
      nextRead = held;
      return {
        ...held,
        resolve: (value: unknown[]) => {
          if (nextRead === held) nextRead = null;
          held.resolve(value);
        },
      };
    },
  };
}
const decisionReads = () =>
  fixture.request.mock.calls.filter(
    ([path, init]) => path.endsWith("/decisions") && !init?.method,
  );
async function confirmPending() {
  fireEvent.click(
    await screen.findByRole("button", { name: "Review pending draft" }),
  );
  fireEvent.click(
    screen.getByRole("button", { name: "Confirm Planning handoff" }),
  );
}
it.each(["Refresh", "Range"])(
  "keeps a pending confirmation locked across attempted %s and preserves uncertain recovery",
  async (trigger) => {
    const c = controlledDecisionWrite();
    await confirmPending();
    const old = c.hold();
    if (trigger === "Refresh")
      fireEvent.click(screen.getByRole("button", { name: "Refresh" }));
    else
      fireEvent.change(screen.getByRole("combobox", { name: "Range" }), {
        target: { value: "7" },
      });
    expect(screen.getByRole("combobox", { name: "Range" })).toHaveProperty(
      "disabled",
      true,
    );
    expect(
      screen.getByRole("button", { name: "Refresh handoff status" }),
    ).toHaveProperty("disabled", true);
    c.commit();
    await act(async () => c.patch.reject(new TypeError("Lost response")));
    await screen.findByText(/could not be confirmed/);
    await act(async () => old.resolve([pendingDraft()]));
    expect(
      screen.queryByRole("button", { name: "Review pending draft" }),
    ).toBeNull();
    expect(screen.getByText(/could not be confirmed/)).toBeTruthy();
    expect(decisionReads()).toHaveLength(1);
    fireEvent.click(
      screen.getByRole("button", { name: "Refresh handoff status" }),
    );
    await screen.findByRole("link", { name: "Open draft" });
    expect(recoveryWrites()).toHaveLength(1);
  },
);
it("requires a fresh post-success read after attempted filter and status refresh during confirmation", async () => {
  const c = controlledDecisionWrite();
  await confirmPending();
  fireEvent.change(screen.getByRole("combobox", { name: "Range" }), {
    target: { value: "7" },
  });
  const old = c.hold();
  fireEvent.click(
    screen.getByRole("button", { name: "Refresh handoff status" }),
  );
  c.commit();
  await act(async () => c.patch.resolve(completedDraft()));
  expect(decisionReads()).toHaveLength(2);
  expect(
    screen.queryByRole("button", { name: "Review pending draft" }),
  ).toBeNull();
  // Only the read issued after the successful command may restore review controls.
  await act(async () => old.resolve([completedDraft()]));
  expect(
    (await screen.findByRole("link", { name: "Open draft" })).getAttribute(
      "href",
    ),
  ).toBe(`/strategy/campaign/${campaignId}`);
  expect(recoveryWrites()).toHaveLength(1);
});
it("locks ordinary acceptance across filters and duplicate clicks, then reads before another write after uncertainty", async () => {
  const c = controlledDecisionWrite(decision());
  const accept = await screen.findByRole("button", { name: "Accept" });
  act(() => {
    fireEvent.click(accept);
    fireEvent.click(accept);
  });
  expect(recoveryWrites()).toHaveLength(1);
  expect(screen.getByRole("combobox", { name: "Range" })).toHaveProperty(
    "disabled",
    true,
  );
  fireEvent.change(screen.getByRole("combobox", { name: "Range" }), {
    target: { value: "7" },
  });
  await act(async () => c.patch.reject(new TypeError("Lost response")));
  await screen.findByText(/could not be confirmed/);
  fireEvent.click(screen.getByRole("button", { name: "Accept" }));
  expect(recoveryWrites()).toHaveLength(1);
  c.commit();
  fireEvent.click(
    screen.getByRole("button", { name: "Refresh handoff status" }),
  );
  await screen.findByRole("link", { name: "Open draft" });
});
it("keeps incompatible pending handoff readable without offering automatic retry", async () => {
  Object.assign(fixture.workspace.selectedWorkspace, { role: "owner" });
  fixture.request.mockImplementation(
    reads(() => [pendingDraft({ handoffRecovery: null })]),
  );
  render(<AnalyticsDashboard />);
  await screen.findByText("Planning handoff is queued.");
  expect(
    screen.queryByRole("button", { name: "Review pending draft" }),
  ).toBeNull();
  expect(recoveryWrites()).toHaveLength(0);
  expect(
    screen.getByText(
      /current owner|original.*owner|cannot.*resume|cannot.*review/i,
    ),
  ).toBeTruthy();
});

it.each(["success", "failure"] as const)(
  "keeps proposal uncertainty when an older status read returns %s and prevents duplicate creates",
  async (outcome) => {
    const old = deferred<unknown[]>(),
      proposal = deferred<unknown>();
    let count = 0;
    const read = reads(() => [pendingDraft()]);
    fixture.request.mockImplementation((path, init) => {
      if (init?.method === "POST") return proposal.promise;
      if (path.endsWith("/learnings"))
        return Promise.resolve([
          {
            id: "learning-a",
            status: "ready",
            canonical_query: {
              platform: "youtube",
              dimension: "campaignId",
              winner: "a",
            },
          },
        ]);
      if (path.endsWith("/decisions") && ++count === 2) return old.promise;
      return read(path, init);
    });
    render(<AnalyticsDashboard />);
    const propose = await screen.findByRole("button", {
      name: "Propose to Planning",
    });
    fireEvent.click(
      screen.getByRole("button", { name: "Refresh handoff status" }),
    );
    act(() => {
      fireEvent.click(propose);
      fireEvent.click(propose);
    });
    expect(
      fixture.request.mock.calls.filter(([, init]) => init?.method === "POST"),
    ).toHaveLength(1);
    await act(async () => proposal.reject(new TypeError("Lost proposal")));
    await screen.findByText(/could not be confirmed/);
    await act(async () =>
      outcome === "success"
        ? old.resolve([pendingDraft()])
        : old.reject(Error("Old read failed")),
    );
    expect(screen.getByText(/could not be confirmed/)).toBeTruthy();
    expect(screen.queryByText(/could not be refreshed/)).toBeNull();
    expect(
      screen.getByRole("button", { name: "Propose to Planning" }),
    ).toHaveProperty("disabled", true);
    fireEvent.click(
      screen.getByRole("button", { name: "Refresh handoff status" }),
    );
    await waitFor(() =>
      expect(
        screen.getByRole("button", { name: "Propose to Planning" }),
      ).toHaveProperty("disabled", false),
    );
    expect(
      fixture.request.mock.calls.filter(([, init]) => init?.method === "POST"),
    ).toHaveLength(1);
  },
);

it.each(["success", "failure"] as const)(
  "keeps the latest filter snapshot after an older dashboard %s",
  async (outcome) => {
    const old = deferred<AnalyticsSummary>();
    let count = 0;
    const read = reads(() => [pendingDraft()]);
    fixture.request.mockImplementation((path, init) => {
      if (path.includes("/analytics?")) {
        count++;
        if (count === 2) return old.promise;
        return Promise.resolve({
          ...summary,
          freshness: count === 1 ? "initial" : "latest-filter",
        });
      }
      return read(path, init);
    });
    render(<AnalyticsDashboard />);
    await screen.findByText(/complete · initial/);
    fireEvent.click(screen.getByRole("button", { name: "Refresh" }));
    fireEvent.change(screen.getByRole("combobox", { name: "Range" }), {
      target: { value: "7" },
    });
    await screen.findByText(/complete · latest-filter/);
    await act(async () =>
      outcome === "success"
        ? old.resolve({ ...summary, freshness: "obsolete-filter" })
        : old.reject(Error("Old read failed")),
    );
    expect(screen.getByText(/complete · latest-filter/)).toBeTruthy();
    expect(
      screen.queryByText(/obsolete-filter|Analytics could not be loaded/),
    ).toBeNull();
    expect(screen.getByRole("combobox", { name: "Range" })).toHaveProperty(
      "value",
      "7",
    );
    expect(recoveryWrites()).toHaveLength(0);
  },
);

it("shows every saved comparison and its exact thresholds on the learning and Planning proposal", async () => {
  const query = {
    platform: "youtube",
    dimension: "campaignId",
    winner: "leading",
    from: "2026-12-01T00:00:00.000Z",
    to: "2026-12-02T00:00:00.000Z",
    comparison: { unmappedRows: 2, issues: [] },
    candidates: [
      { id: "leading", impressions: "1000", engagements: "30", exclusions: [] },
      {
        id: "other",
        impressions: "9007199254740993",
        engagements: "20",
        exclusions: [],
      },
    ],
  };
  const read = reads(() => [
    decision({ learning_query: query, numerator: "30", denominator: "1000" }),
  ]);
  fixture.request.mockImplementation((path, init) =>
    path.endsWith("/learnings") && !init?.method
      ? Promise.resolve([
          {
            id: "learning-a",
            status: "ready",
            canonical_query: query,
            numerator: "30",
            denominator: "1000",
          },
        ])
      : read(path, init),
  );
  render(<AnalyticsDashboard />);
  await screen.findByRole("button", { name: "Propose to Planning" });
  const summaries = screen.getAllByText("Review comparison (2 candidates)");
  expect(summaries).toHaveLength(2);
  for (const el of summaries) fireEvent.click(el);
  expect(
    screen.getAllByRole("row", { name: /other 9007199254740993 20/ }),
  ).toHaveLength(2);
  expect(
    screen.getAllByText(/1,000 impressions and 20 engagements/),
  ).toHaveLength(2);
  expect(screen.getAllByText(/2 metric rows had no campaign ID/)).toHaveLength(
    2,
  );
  expect(screen.getAllByText(/2026-12-01T00:00:00.000Z/)).toHaveLength(2);
  expect(fixture.request.mock.calls.every(([, init]) => !init?.method)).toBe(
    true,
  );
});
it("explains insufficient metrics without presenting missing totals as zero", async () => {
  const read = reads(() => []);
  fixture.request.mockImplementation((path, init) =>
    path.endsWith("/learnings") && !init?.method
      ? Promise.resolve([
          {
            id: "incomplete",
            status: "insufficient",
            numerator: null,
            denominator: null,
            canonical_query: {
              platform: "youtube",
              dimension: "campaignId",
              winner: null,
              comparison: { unmappedRows: 0, issues: [] },
              candidates: [
                {
                  id: "unmeasured",
                  impressions: "1000",
                  engagements: null,
                  exclusions: ["missing_engagements"],
                },
                {
                  id: "measured",
                  impressions: "1000",
                  engagements: "0",
                  exclusions: ["low_engagements"],
                },
              ],
            },
          },
        ])
      : read(path, init),
  );
  render(<AnalyticsDashboard />);
  fireEvent.click(await screen.findByText("Review comparison (2 candidates)"));
  expect(
    screen.getByRole("row", { name: /unmeasured 1000 Unknown .*incomplete/i }),
  ).toBeTruthy();
  expect(
    screen.getByRole("row", { name: /measured 1000 0 .*below/i }),
  ).toBeTruthy();
  expect(
    screen.queryByRole("button", { name: "Propose to Planning" }),
  ).toBeNull();
});

it("distinguishes legacy totals on a historical proposal from verified counts and a current winner", async () => {
  fixture.request.mockImplementation(
    reads(() => [
      decision({
        learning_status: "stale",
        learning_query: {
          platform: "youtube",
          dimension: "campaignId",
          winner: "old",
          candidates: [
            { id: "old", impressions: "1000", engagements: "25" },
            { id: "unknown", impressions: "0", engagements: "0" },
          ],
        },
      }),
    ]),
  );
  render(<AnalyticsDashboard />);
  fireEvent.click(await screen.findByText("Review comparison (2 candidates)"));
  expect(screen.getByText(/historical evidence/i)).toBeTruthy();
  expect(
    screen.getByText(/recorded zero may reflect missing data/i),
  ).toBeTruthy();
  expect(
    screen.getByRole("row", { name: "unknown 0 0 Unavailable" }),
  ).toBeTruthy();
  expect(screen.queryByText(/Winner old/)).toBeNull();
  expect(screen.queryByRole("button", { name: "Accept" })).toBeNull();
  expect(screen.getByRole("button", { name: "Dismiss" })).toBeTruthy();
});
