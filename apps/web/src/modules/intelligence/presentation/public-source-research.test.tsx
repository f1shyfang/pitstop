// @vitest-environment jsdom
import {
  act,
  cleanup,
  fireEvent,
  render,
  screen,
  waitFor,
} from "@testing-library/react";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import { ApiError } from "@/lib/client/api-fetch";
import { PublicSourceResearchClient } from "./public-source-research";

type Workspace = {
  status: string;
  actor: { id: string };
  selectedWorkspace: { id: string; role: string };
  generation: number;
  current: () => Workspace;
};
const h = vi.hoisted(() => ({
  request: vi.fn(),
  workspace: {} as Workspace,
  customer: true,
  trend: true,
}));
vi.mock("@/lib/client/api-fetch", async (original) => ({
  ...(await original<typeof import("@/lib/client/api-fetch")>()),
  useWorkspaceApi: () => ({ request: h.request }),
}));
vi.mock("@/components/providers/workspace-provider", () => ({
  useWorkspace: () => h.workspace,
}));
const job = {
  id: "job-a",
  type: "customer_sources",
  state: "succeeded",
  billing_state: "settled",
  pilotSource: true,
  cancelRequested: false,
};
const finding = {
  evidenceId: "source-a",
  revision: 3,
  excerpt: "Public observation",
  referenceUrl: "https://example.test/public",
  capturedAt: "2026-12-16T00:00:00Z",
  provider: "tavily",
  providerVersion: "search",
  sourceClass: "discovered_source",
};
const detail = {
  ...job,
  sourceResults: {
    deliveredCount: 1,
    unavailableCount: 0,
    findings: [finding],
  },
};
let defaultHistoryJob = job;
beforeEach(() => {
  defaultHistoryJob = job;
  h.customer = true;
  h.trend = true;
  h.workspace = {
    status: "ready",
    actor: { id: "actor" },
    selectedWorkspace: { id: "workspace", role: "owner" },
    generation: 1,
    current: () => h.workspace,
  };
  h.request.mockReset();
  h.request.mockImplementation(async (path, init) => {
    if (path.endsWith("/capabilities"))
      return {
        research: {
          sourceDiscovery: {
            customer_sources: {
              available: h.customer,
              unavailableReasons: ["customer_gate"],
            },
            trend_sources: {
              available: h.trend,
              unavailableReasons: ["trend_gate"],
            },
          },
        },
      };
    if (init?.method) return { id: job.id, state: "queued" };
    if (path.endsWith(`/research-jobs/${job.id}`)) return detail;
    return [defaultHistoryJob];
  });
});
afterEach(() => {
  cleanup();
  vi.useRealTimers();
});
const click = (name: string) =>
  fireEvent.click(screen.getByRole("button", { name }));
const open = async () => {
  await screen.findByRole("button", { name: "Open research job-a" });
  click("Open research job-a");
  await screen.findByText("Public observation");
};
function implementation() {
  const value = h.request.getMockImplementation();
  if (!value) throw Error("Missing transport");
  return value;
}
it("lets members reopen exact sourced findings with safe source links while withholding writes", async () => {
  h.workspace.selectedWorkspace.role = "member";
  render(<PublicSourceResearchClient />);
  await open();
  expect(
    screen.queryByRole("button", { name: "Search public sources" }),
  ).toBeNull();
  expect(screen.getByText(/Revision 3/)).toBeTruthy();
  const link = screen.getByRole("link", { name: "Open public source" });
  expect(link.getAttribute("rel")).toContain("noreferrer");
  expect(link.getAttribute("referrerpolicy")).toBe("no-referrer");
});
it("gates each source independently and posts a bounded explicit query with a UUID", async () => {
  h.customer = false;
  render(<PublicSourceResearchClient />);
  await screen.findByText(/customer gate/);
  fireEvent.change(screen.getByLabelText("Public source query"), {
    target: { value: "  market observations  " },
  });
  expect(
    (
      screen.getByRole("button", {
        name: "Search public sources",
      }) as HTMLButtonElement
    ).disabled,
  ).toBe(true);
  fireEvent.change(screen.getByLabelText("Source research type"), {
    target: { value: "trend_sources" },
  });
  click("Search public sources");
  await screen.findByText("Public observation");
  const writes = h.request.mock.calls.filter(
    ([, init]) => init?.method === "POST",
  );
  expect(writes).toHaveLength(1);
  expect(JSON.parse(writes[0][1].body)).toEqual({
    type: "trend_sources",
    query: "market observations",
  });
  expect(new Headers(writes[0][1].headers).get("Idempotency-Key")).toMatch(
    /^[0-9a-f-]{36}$/,
  );
});
it("preserves exact uncertain start retry through evidence activity and capability outage", async () => {
  let attempts = 0;
  const base = implementation();
  h.request.mockImplementation((path, init) =>
    init?.method === "POST"
      ? ++attempts === 1
        ? Promise.reject(Error("Search response lost"))
        : Promise.resolve({ id: job.id })
      : base(path, init),
  );
  const view = render(<PublicSourceResearchClient />);
  await screen.findByRole("button", { name: "Open research job-a" });
  fireEvent.change(screen.getByLabelText("Public source query"), {
    target: { value: "public search query" },
  });
  click("Search public sources");
  await screen.findByText("Search response lost");
  h.customer = false;
  view.rerender(
    <PublicSourceResearchClient evidenceGeneration={1} evidencePending />,
  );
  view.rerender(<PublicSourceResearchClient evidenceGeneration={2} />);
  click("Retry exact request");
  await screen.findByText("Public observation");
  const writes = h.request.mock.calls.filter(
    ([, init]) => init?.method === "POST",
  );
  expect(writes).toHaveLength(2);
  expect(writes[1][1].body).toBe(writes[0][1].body);
  expect(writes[1][1].headers).toEqual(writes[0][1].headers);
});
it("records explicit cancellation independently of new-search capability and displays pending/unknown honestly", async () => {
  defaultHistoryJob = { ...job, state: "running", billing_state: "unknown" };
  h.customer = false;
  const base = implementation();
  h.request.mockImplementation((path, init) =>
    path.endsWith(`/research-jobs/${job.id}`) && !init?.method
      ? Promise.resolve({
          ...detail,
          state: "running",
          billing_state: "unknown",
        })
      : base(path, init),
  );
  render(<PublicSourceResearchClient />);
  await open();
  expect(screen.getByText(/outcome is unknown/)).toBeTruthy();
  click("Cancel research");
  await waitFor(() =>
    expect(
      h.request.mock.calls.some(([, init]) => init?.method === "POST"),
    ).toBe(true),
  );
  const write = h.request.mock.calls.find(
    ([, init]) => init?.method === "POST",
  );
  expect(JSON.parse(write?.[1].body)).toEqual({ action: "cancel" });
});
it("clears findings on evidence changes and ignores old held detail reads", async () => {
  const base = implementation();
  let finish!: (value: unknown) => void;
  let reads = 0;
  h.request.mockImplementation((path, init) =>
    path.endsWith(`/research-jobs/${job.id}`) && !init?.method && ++reads === 1
      ? new Promise((resolve) => {
          finish = resolve;
        })
      : base(path, init),
  );
  const view = render(<PublicSourceResearchClient />);
  await screen.findByRole("button", { name: "Open research job-a" });
  click("Open research job-a");
  await waitFor(() => expect(finish).toBeTruthy());
  view.rerender(
    <PublicSourceResearchClient evidencePending evidenceGeneration={1} />,
  );
  await act(async () => finish(detail));
  expect(screen.queryByText("Public observation")).toBeNull();
  view.rerender(<PublicSourceResearchClient evidenceGeneration={2} />);
  await screen.findByText("Public observation");
  h.workspace = { ...h.workspace, actor: { id: "other" } };
  view.rerender(<PublicSourceResearchClient evidenceGeneration={2} />);
  expect(screen.queryByText("Public observation")).toBeNull();
});
it.each(["unknown", "settled"])(
  "claims zero findings only for settled success (%s)",
  async (billing) => {
    const base = implementation();
    h.request.mockImplementation((path, init) =>
      path.endsWith(`/research-jobs/${job.id}`) && !init?.method
        ? Promise.resolve({
            ...detail,
            billing_state: billing,
            sourceResults: {
              deliveredCount: 0,
              unavailableCount: 0,
              findings: [],
            },
          })
        : base(path, init),
    );
    render(<PublicSourceResearchClient />);
    await screen.findByRole("button", { name: "Open research job-a" });
    click("Open research job-a");
    await screen.findByRole("button", { name: "Refresh research status" });
    await waitFor(() =>
      expect(screen.queryByText("Loading research status…")).toBeNull(),
    );
    expect(
      Boolean(screen.queryByText("No public sources were returned.")),
    ).toBe(billing === "settled");
  },
);
it("exposes read failure recovery without replacing it with empty findings", async () => {
  const base = implementation();
  h.request.mockImplementation((path, init) =>
    path.endsWith(`/research-jobs/${job.id}`) && !init?.method
      ? Promise.reject(new ApiError("UNAVAILABLE", "Research read failed", 503))
      : base(path, init),
  );
  render(<PublicSourceResearchClient />);
  await screen.findByRole("button", { name: "Open research job-a" });
  click("Open research job-a");
  await screen.findByText("Research read failed");
  expect(
    screen.getByRole("button", { name: "Refresh research status" }),
  ).toBeTruthy();
  expect(screen.queryByText("No public sources were returned.")).toBeNull();
});
it.each([
  "javascript:alert(1)",
  "https://user:password@example.test/private",
  "data:text/html,test",
])("renders finding text without unsafe external links (%s)", async (url) => {
  const base = implementation();
  h.request.mockImplementation((path, init) =>
    path.endsWith(`/research-jobs/${job.id}`) && !init?.method
      ? Promise.resolve({
          ...detail,
          sourceResults: {
            ...detail.sourceResults,
            findings: [{ ...finding, referenceUrl: url }],
          },
        })
      : base(path, init),
  );
  render(<PublicSourceResearchClient />);
  await open();
  expect(screen.queryByRole("link", { name: "Open public source" })).toBeNull();
});
it("keeps readable research when capability loading fails and denies new starts", async () => {
  const base = implementation();
  h.request.mockImplementation((path, init) =>
    path.endsWith("/capabilities")
      ? Promise.reject(Error("Readiness unavailable"))
      : base(path, init),
  );
  render(<PublicSourceResearchClient />);
  await open();
  expect(screen.getByText(/Readiness unavailable/)).toBeTruthy();
  fireEvent.change(screen.getByLabelText("Public source query"), {
    target: { value: "valid public query" },
  });
  expect(
    (
      screen.getByRole("button", {
        name: "Search public sources",
      }) as HTMLButtonElement
    ).disabled,
  ).toBe(true);
});
it("retains an uncertain cancellation key and reopens its current status without capability readiness", async () => {
  defaultHistoryJob = { ...job, state: "running", billing_state: "unknown" };
  h.customer = false;
  h.trend = false;
  const base = implementation();
  let writes = 0;
  h.request.mockImplementation((path, init) =>
    init?.method === "POST"
      ? ++writes === 1
        ? Promise.reject(
            new ApiError("UNAVAILABLE", "Cancel response lost", 503),
          )
        : Promise.resolve({ id: job.id })
      : path.endsWith(`/research-jobs/${job.id}`)
        ? Promise.resolve({
            ...detail,
            state: "running",
            billing_state: "unknown",
            cancelRequested: writes > 1,
          })
        : base(path, init),
  );
  const view = render(<PublicSourceResearchClient />);
  await open();
  click("Cancel research");
  await screen.findByText("Cancel response lost");
  view.rerender(<PublicSourceResearchClient evidenceGeneration={1} />);
  click("Retry exact request");
  await screen.findByText("Cancellation was requested.");
  const calls = h.request.mock.calls.filter(
    ([, init]) => init?.method === "POST",
  );
  expect(calls).toHaveLength(2);
  expect(calls[1][1].body).toBe(calls[0][1].body);
  expect(calls[1][1].headers).toEqual(calls[0][1].headers);
  expect(screen.queryByRole("button", { name: "Cancel research" })).toBeNull();
});
it.each(["workspace", "role"])(
  "ignores a held start acknowledgment and clears query after %s changes",
  async (scope) => {
    const base = implementation();
    let finish!: (value: unknown) => void;
    h.request.mockImplementation((path, init) =>
      init?.method === "POST"
        ? new Promise((resolve) => {
            finish = resolve;
          })
        : base(path, init),
    );
    const view = render(<PublicSourceResearchClient />);
    await screen.findByRole("button", { name: "Open research job-a" });
    fireEvent.change(screen.getByLabelText("Public source query"), {
      target: { value: "old actor search" },
    });
    click("Search public sources");
    await waitFor(() => expect(finish).toBeTruthy());
    h.workspace = {
      ...h.workspace,
      ...(scope === "workspace"
        ? { generation: 2, selectedWorkspace: { id: "other", role: "owner" } }
        : { selectedWorkspace: { id: "workspace", role: "member" } }),
    };
    view.rerender(<PublicSourceResearchClient />);
    await act(async () => finish({ id: job.id }));
    expect(screen.queryByText("Research request accepted.")).toBeNull();
    expect(screen.queryByText("Public observation")).toBeNull();
    expect(screen.queryByDisplayValue("old actor search")).toBeNull();
  },
);
it("retains in-flight start completion across non-scope evidence refresh without another dispatch", async () => {
  const base = implementation();
  let finish!: (value: unknown) => void;
  h.request.mockImplementation((path, init) =>
    init?.method === "POST"
      ? new Promise((resolve) => {
          finish = resolve;
        })
      : base(path, init),
  );
  const view = render(<PublicSourceResearchClient />);
  await screen.findByRole("button", { name: "Open research job-a" });
  fireEvent.change(screen.getByLabelText("Public source query"), {
    target: { value: "public search" },
  });
  click("Search public sources");
  view.rerender(
    <PublicSourceResearchClient evidencePending evidenceGeneration={1} />,
  );
  await act(async () => finish({ id: job.id }));
  expect(screen.queryByText("Public observation")).toBeNull();
  view.rerender(<PublicSourceResearchClient evidenceGeneration={2} />);
  await screen.findByText("Public observation");
  expect(
    h.request.mock.calls.filter(([, init]) => init?.method === "POST"),
  ).toHaveLength(1);
});

it("bounds automatic status reads and never redispatches unknown work", async () => {
  defaultHistoryJob = { ...job, state: "running", billing_state: "unknown" };
  const base = implementation();
  h.request.mockImplementation((path, init) =>
    path.endsWith(`/research-jobs/${job.id}`) && !init?.method
      ? Promise.resolve({
          ...detail,
          state: "running",
          billing_state: "unknown",
        })
      : base(path, init),
  );
  vi.useFakeTimers();
  render(<PublicSourceResearchClient />);
  await act(async () => {});
  click("Open research job-a");
  await act(async () => {});
  expect(screen.getByText("Public observation")).toBeTruthy();
  await act(async () => vi.advanceTimersByTimeAsync(31_000));
  expect(
    screen.getByText(
      "Automatic status checks paused. Refresh status to continue.",
    ),
  ).toBeTruthy();
  const reads = () =>
    h.request.mock.calls.filter(
      ([path, init]) =>
        path.endsWith(`/research-jobs/${job.id}`) && !init?.method,
    ).length;
  expect(reads()).toBe(10);
  await act(async () => vi.advanceTimersByTimeAsync(31_000));
  expect(reads()).toBe(10);
  expect(h.request.mock.calls.some(([, init]) => init?.method === "POST")).toBe(
    false,
  );
});
it("counts unavailable delivered findings without relabeling them as zero results", async () => {
  const base = implementation();
  h.request.mockImplementation((path, init) =>
    path.endsWith(`/research-jobs/${job.id}`) && !init?.method
      ? Promise.resolve({
          ...detail,
          sourceResults: {
            deliveredCount: 1,
            unavailableCount: 1,
            findings: [],
          },
        })
      : base(path, init),
  );
  render(<PublicSourceResearchClient />);
  await screen.findByRole("button", { name: "Open research job-a" });
  click("Open research job-a");
  await screen.findByText(
    "Some captured findings are unavailable after evidence changes.",
  );
  expect(screen.queryByText("No public sources were returned.")).toBeNull();
});

it("reconciles the saved status in history when the opened job has finished", async () => {
  const normal = implementation();
  h.request.mockImplementation(async (path, init) =>
    path.endsWith("/research-jobs")
      ? [{ ...job, state: "queued" }]
      : normal(path, init),
  );
  render(<PublicSourceResearchClient />);
  await screen.findByText(/Customer sources · queued/);
  await open();
  expect(screen.queryByText(/Customer sources · queued/)).toBeNull();
  expect(screen.getByText(/Customer sources · succeeded/)).toBeTruthy();
  click("Close research");
  expect(screen.getByText(/Customer sources · succeeded/)).toBeTruthy();
});
it("rechecks an open finding on history refresh and no longer shows removed content", async () => {
  const normal = implementation();
  let unavailable = false;
  h.request.mockImplementation((path, init) =>
    unavailable && path.endsWith(`/research-jobs/${job.id}`)
      ? Promise.resolve({
          ...job,
          sourceResults: {
            deliveredCount: 1,
            unavailableCount: 1,
            findings: [],
          },
        })
      : normal(path, init),
  );
  render(<PublicSourceResearchClient />);
  await open();
  unavailable = true;
  click("Refresh research history");
  await screen.findByText(/1 delivered · 1 unavailable/);
  expect(screen.queryByText("Public observation")).toBeNull();
  expect(screen.queryByRole("link", { name: "Open public source" })).toBeNull();
});

it("preserves a terminal detail when a late history response still says queued", async () => {
  const normal = implementation();
  let read = 0;
  let history!: (value: unknown) => void;
  h.request.mockImplementation((path, init) =>
    path.endsWith("/research-jobs") && ++read > 1
      ? new Promise((resolve) => {
          history = resolve;
        })
      : normal(path, init),
  );
  render(<PublicSourceResearchClient />);
  await open();
  click("Refresh research history");
  await screen.findByText("Public observation");
  await act(async () => history([{ ...job, state: "queued" }]));
  click("Close research");
  expect(screen.getByText(/Customer sources · succeeded/)).toBeTruthy();
  expect(screen.queryByText(/Customer sources · queued/)).toBeNull();
});
it("reports a finished job when cancellation lost the race to completion", async () => {
  defaultHistoryJob = { ...job, state: "queued", billing_state: "reserved" };
  const normal = implementation();
  let completed = false;
  h.request.mockImplementation(async (path, init) => {
    if (init?.method) {
      completed = true;
      return { ...job, cancelRequested: false };
    }
    if (path.endsWith(job.id))
      return completed
        ? detail
        : { ...job, state: "queued", billing_state: "reserved" };
    return normal(path, init);
  });
  render(<PublicSourceResearchClient />);
  fireEvent.click(
    await screen.findByRole("button", { name: "Open research job-a" }),
  );
  fireEvent.click(
    await screen.findByRole("button", { name: "Cancel research" }),
  );
  await screen.findByText("Public observation");
  expect(screen.queryByText(/Cancellation requested/)).toBeNull();
  expect(screen.getByText(/already finished/i)).toBeTruthy();
});
it("keeps history and cancellation usable while search capabilities are still loading", async () => {
  const normal = implementation();
  let cancelled = false;
  h.request.mockImplementation(async (path, init) => {
    if (path.endsWith("/capabilities")) return new Promise(() => {});
    if (init?.method) {
      cancelled = true;
      return { ...job, cancelRequested: true };
    }
    const queued = {
      ...job,
      state: "queued",
      billing_state: "reserved",
      cancelRequested: cancelled,
    };
    if (path.endsWith(job.id)) return queued;
    if (path.endsWith("/research-jobs")) return [queued];
    return normal(path, init);
  });
  render(<PublicSourceResearchClient />);
  fireEvent.click(
    await screen.findByRole("button", { name: "Open research job-a" }),
  );
  fireEvent.click(
    await screen.findByRole("button", { name: "Cancel research" }),
  );
  await screen.findByText("Cancellation was requested.");
  expect(
    screen.getByRole("button", { name: "Search public sources" }),
  ).toHaveProperty("disabled", true);
  expect(h.request.mock.calls.filter(([, init]) => init?.method)).toHaveLength(
    1,
  );
});

it("allows cancellation of queued work while preserving an unrelated uncertain admission", async () => {
  const normal = implementation();
  let starts = 0;
  let cancels = 0;
  h.request.mockImplementation(async (path, init) => {
    const queued = {
      ...job,
      state: "queued",
      billing_state: "reserved",
      cancelRequested: cancels > 0,
    };
    if (path.endsWith("/research-jobs")) {
      if (!init?.method) return [queued];
      if (++starts === 1) {
        h.customer = false;
        throw new ApiError(
          "PROVIDER_UNAVAILABLE",
          "Admission unavailable",
          503,
        );
      }
      return { id: "job-b" };
    }
    if (path.endsWith(job.id)) {
      if (init?.method) ++cancels;
      return { ...queued, cancelRequested: cancels > 0 };
    }
    if (path.endsWith("job-b")) return { ...detail, id: "job-b" };
    return normal(path, init);
  });
  render(<PublicSourceResearchClient />);
  await screen.findByRole("button", { name: "Open research job-a" });
  fireEvent.change(screen.getByLabelText("Public source query"), {
    target: { value: "new subject" },
  });
  click("Search public sources");
  await screen.findByText("Admission unavailable");
  click("Refresh research history");
  await screen.findByText(/customer gate/);
  click("Open research job-a");
  fireEvent.click(
    await screen.findByRole("button", { name: "Cancel research" }),
  );
  await screen.findByText("Cancellation was requested.");
  expect(cancels).toBe(1);
  click("Retry exact request");
  await screen.findByText("Public observation");
  const writes = h.request.mock.calls.filter(([, init]) => init?.method);
  expect(writes).toHaveLength(3);
  expect(writes[2]).toEqual(writes[0]);
});
it.each([
  {
    name: "terminal",
    newStatus: {
      state: "succeeded",
      billing_state: "settled",
      cancelRequested: false,
    },
    expected: /Customer sources · succeeded/,
  },
  {
    name: "running",
    newStatus: {
      state: "running",
      billing_state: "reserved",
      cancelRequested: false,
    },
    expected: /Customer sources · running/,
  },
  {
    name: "cancellation",
    newStatus: {
      state: "queued",
      billing_state: "reserved",
      cancelRequested: true,
    },
    expected: /Cancellation requested/,
  },
])(
  "keeps $name progress when newer history arrives before an older detail refresh",
  async ({ newStatus, expected }) => {
    const normal = implementation();
    let historyReads = 0;
    let detailReads = 0;
    let finish!: (value: unknown) => void;
    const queued = {
      ...job,
      state: "queued",
      billing_state: "reserved",
      cancelRequested: false,
    };
    h.request.mockImplementation(async (path, init) => {
      if (path.endsWith("/research-jobs") && !init?.method)
        return [++historyReads === 1 ? queued : { ...queued, ...newStatus }];
      if (path.endsWith(job.id) && !init?.method) {
        if (++detailReads === 2)
          return new Promise((resolve) => {
            finish = resolve;
          });
        return queued;
      }
      return normal(path, init);
    });
    render(<PublicSourceResearchClient />);
    click(
      (await screen.findByRole("button", { name: "Open research job-a" }))
        .textContent ?? "Open research job-a",
    );
    await screen.findByRole("button", { name: "Cancel research" });
    click("Refresh research history");
    await waitFor(() => expect(finish).toBeTruthy());
    await screen.findByText(expected);
    await act(async () => finish(queued));
    if (newStatus.cancelRequested)
      expect(
        screen.queryByRole("button", { name: "Cancel research" }),
      ).toBeNull();
    click("Close research");
    expect(screen.getByText(expected)).toBeTruthy();
    expect(screen.queryByText("Public observation")).toBeNull();
  },
);
it("keeps cancellation and running detail progress when an older history page arrives later", async () => {
  const normal = implementation();
  let reads = 0;
  let finish!: (value: unknown) => void;
  const queued = {
    ...job,
    state: "queued",
    billing_state: "reserved",
    cancelRequested: false,
  };
  h.request.mockImplementation(async (path, init) => {
    if (path.endsWith("/research-jobs") && !init?.method)
      return ++reads === 1
        ? [queued]
        : new Promise((resolve) => {
            finish = resolve;
          });
    if (path.endsWith(job.id) && !init?.method)
      return { ...queued, state: "running", cancelRequested: true };
    return normal(path, init);
  });
  render(<PublicSourceResearchClient />);
  click(
    (await screen.findByRole("button", { name: "Open research job-a" }))
      .textContent ?? "Open research job-a",
  );
  await screen.findByText("Cancellation was requested.");
  click("Refresh research history");
  await waitFor(() => expect(finish).toBeTruthy());
  await screen.findByText("Cancellation was requested.");
  await act(async () => finish([queued]));
  expect(screen.queryByRole("button", { name: "Cancel research" })).toBeNull();
  click("Close research");
  expect(screen.getByText(/Customer sources · running/)).toBeTruthy();
  expect(screen.getByText(/Cancellation requested/)).toBeTruthy();
});
it("bounds stale-detail reconciliation and never invents completed findings from a history row", async () => {
  const normal = implementation();
  let historyReads = 0;
  let detailReads = 0;
  let finish!: (value: unknown) => void;
  const queued = {
    ...job,
    state: "queued",
    billing_state: "reserved",
    cancelRequested: false,
  };
  h.request.mockImplementation(async (path, init) => {
    if (path.endsWith("/research-jobs") && !init?.method)
      return [++historyReads === 1 ? queued : job];
    if (path.endsWith(job.id) && !init?.method) {
      if (++detailReads === 2)
        return new Promise((resolve) => {
          finish = resolve;
        });
      return { ...queued, sourceResults: detail.sourceResults };
    }
    return normal(path, init);
  });
  render(<PublicSourceResearchClient />);
  await open();
  click("Refresh research history");
  await waitFor(() => expect(finish).toBeTruthy());
  await screen.findByText(/Customer sources · succeeded/);
  await act(async () => finish(queued));
  await screen.findByText(
    "Findings are unavailable. Refresh research status to retry.",
  );
  expect(detailReads).toBe(3);
  expect(screen.queryByText("Public observation")).toBeNull();
  expect(h.request.mock.calls.some(([, init]) => init?.method)).toBe(false);
});
it("rechecks completed findings after history advances beyond already-returned detail", async () => {
  const normal = implementation();
  let historyReads = 0;
  let detailReads = 0;
  let finish!: (value: unknown) => void;
  const queued = {
    ...job,
    state: "queued",
    billing_state: "reserved",
    cancelRequested: false,
  };
  h.request.mockImplementation(async (path, init) => {
    if (path.endsWith("/research-jobs") && !init?.method)
      return ++historyReads === 1
        ? [queued]
        : new Promise((resolve) => {
            finish = resolve;
          });
    if (path.endsWith(job.id) && !init?.method)
      return ++detailReads < 3 ? queued : detail;
    return normal(path, init);
  });
  render(<PublicSourceResearchClient />);
  click(
    (await screen.findByRole("button", { name: "Open research job-a" }))
      .textContent ?? "Open research job-a",
  );
  await screen.findByRole("button", { name: "Cancel research" });
  click("Refresh research history");
  await waitFor(() => expect(detailReads).toBe(2));
  await act(async () => finish([job]));
  await screen.findByText("Public observation");
  expect(detailReads).toBe(3);
  click("Close research");
  expect(screen.getByText(/Customer sources · succeeded/)).toBeTruthy();
});
it("retains acknowledged cancellation when subsequent list and detail reads are older", async () => {
  const normal = implementation();
  const queued = {
    ...job,
    state: "queued",
    billing_state: "reserved",
    cancelRequested: false,
  };
  h.request.mockImplementation(async (path, init) => {
    if (init?.method) return { id: job.id, cancelRequested: true };
    if (path.endsWith("/research-jobs")) return [queued];
    if (path.endsWith(job.id)) return queued;
    return normal(path, init);
  });
  render(<PublicSourceResearchClient />);
  click(
    (await screen.findByRole("button", { name: "Open research job-a" }))
      .textContent ?? "Open research job-a",
  );
  click(
    (await screen.findByRole("button", { name: "Cancel research" }))
      .textContent ?? "Cancel research",
  );
  await screen.findByText("Cancellation was requested.");
  expect(screen.queryByRole("button", { name: "Cancel research" })).toBeNull();
});
