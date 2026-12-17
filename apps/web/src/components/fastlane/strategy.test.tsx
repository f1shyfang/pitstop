// @vitest-environment jsdom
import {
  act,
  cleanup,
  fireEvent,
  render,
  screen,
  waitFor,
  within,
} from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { clearCampaignStartMemory } from "./campaign-start-recovery";
import { Strategy } from "./strategy";

const {
  planningFetch,
  workspaceRequest,
  isCurrent,
  getGeneration,
  setGeneration,
  getWorkspaceId,
  setWorkspaceId,
  nextIdempotencyKey,
  resetIdempotencyKey,
} = vi.hoisted(() => {
  let generation = 1;
  let workspaceId = "workspace-1";
  let idempotencySequence = 0;
  return {
    planningFetch: vi.fn(),
    workspaceRequest: vi.fn(),
    isCurrent: (value: number) => value === generation,
    getGeneration: () => generation,
    getWorkspaceId: () => workspaceId,
    setGeneration: (value: number) => {
      generation = value;
    },
    setWorkspaceId: (value: string) => {
      workspaceId = value;
    },
    nextIdempotencyKey: () =>
      `b03ae3c7-0761-4dc9-8594-${String(++idempotencySequence).padStart(12, "0")}`,
    resetIdempotencyKey: () => {
      idempotencySequence = 0;
    },
  };
});

const researchHarness = vi.hoisted(() => ({
  enabled: false,
  role: "owner",
  actor: "actor-a",
  session: "session-a",
  status: "ready",
  joinedAt: "2026-01-01",
}));
vi.mock("@/modules/planning/presentation/campaign-research-panel", async () => {
  const actual = await vi.importActual<
    typeof import("@/modules/planning/presentation/campaign-research-panel")
  >("@/modules/planning/presentation/campaign-research-panel");
  return {
    CampaignResearchPanel: (
      props: Parameters<typeof actual.CampaignResearchPanel>[0],
    ) =>
      researchHarness.enabled ? (
        <actual.CampaignResearchPanel {...props} />
      ) : null,
  };
});
beforeEach(() => {
  researchHarness.enabled = false;
  researchHarness.role = "owner";
  researchHarness.actor = "actor-a";
  researchHarness.session = "session-a";
  researchHarness.status = "ready";
  researchHarness.joinedAt = "2026-01-01";
});

vi.mock("@clerk/nextjs", () => ({
  useAuth: () => ({
    isLoaded: true,
    isSignedIn: true,
    sessionId: researchHarness.session,
  }),
}));
vi.mock("@/components/providers/workspace-provider", () => ({
  useWorkspace: () => ({
    current: () => ({
      status: researchHarness.status,
      actor: { id: researchHarness.actor },
      generation: getGeneration(),
      selectedWorkspace: {
        id: getWorkspaceId(),
        role: researchHarness.role,
        joinedAt: researchHarness.joinedAt,
      },
    }),
    status: researchHarness.status,
    actor: { id: researchHarness.actor },
    generation: getGeneration(),
    selectedWorkspace: {
      id: getWorkspaceId(),
      role: researchHarness.role,
      joinedAt: researchHarness.joinedAt,
    },
  }),
}));

vi.mock("@/modules/planning/client/api", () => ({
  idempotencyKey: nextIdempotencyKey,
  usePlanningFetch: () => planningFetch,
  usePlanningWorkspace: () => ({
    generation: getGeneration(),
    workspaceId: getWorkspaceId(),
    isCurrent,
  }),
}));

vi.mock("@/lib/client/api-fetch", () => ({
  useWorkspaceApi: () => ({ request: workspaceRequest }),
}));

vi.mock("@/modules/publishing/client/calendar-client", () => ({
  CalendarClient: () => null,
}));

vi.mock("next/link", () => ({
  default: ({
    href,
    children,
    ...props
  }: React.AnchorHTMLAttributes<HTMLAnchorElement>) => (
    <a href={href} {...props}>
      {children}
    </a>
  ),
}));

const navigation = vi.hoisted(() => ({ push: vi.fn() }));
vi.mock("next/navigation", () => ({ useRouter: () => navigation }));

vi.mock("./ui", () => ({
  Button: ({
    children,
    href,
    disabled,
    onClick,
    type = "button",
  }: {
    children: React.ReactNode;
    href?: string;
    disabled?: boolean;
    onClick?: () => void;
    type?: "button" | "submit";
  }) =>
    href ? (
      <a href={href}>{children}</a>
    ) : (
      <button type={type} disabled={disabled} onClick={onClick}>
        {children}
      </button>
    ),
  Empty: () => null,
  Icon: () => null,
  Modal: ({
    title,
    children,
  }: {
    title: string;
    children: React.ReactNode;
  }) => (
    <div role="dialog" aria-label={title}>
      {children}
    </div>
  ),
  PageHeader: ({ title }: { title: string }) => <h1>{title}</h1>,
  Pills: () => null,
  Tabs: () => null,
  Toggle: () => null,
}));

function deferred<T>() {
  let resolve!: (value: T) => void;
  let reject!: (reason?: unknown) => void;
  const promise = new Promise<T>((complete, fail) => {
    resolve = complete;
    reject = fail;
  });
  return { promise, resolve, reject };
}

describe("Strategy goal version lifecycle", () => {
  afterEach(cleanup);

  beforeEach(() => {
    planningFetch.mockReset();
    setGeneration(1);
    setWorkspaceId("workspace-1");
    resetIdempotencyKey();
  });

  it("retries a failed objective read before saving with its loaded version", async () => {
    let objectiveReads = 0;
    const patchCalls: RequestInit[] = [];

    planningFetch.mockImplementation((path: string, init?: RequestInit) => {
      if (path === "/api/planning/objective" && !init?.method) {
        objectiveReads += 1;
        if (objectiveReads === 1)
          return Promise.reject(new Error("Temporarily unavailable."));
        return Promise.resolve({ text: "Previous goal", version: 4 });
      }
      if (path === "/api/planning/audiences")
        return Promise.resolve({ items: [] });
      if (path === "/api/planning/campaigns")
        return Promise.resolve({ items: [] });
      if (path === "/api/planning/objective" && init?.method === "PATCH") {
        patchCalls.push(init);
        return Promise.resolve({ text: "Serve more customers", version: 5 });
      }
      throw new Error(`Unexpected Planning request: ${path}`);
    });

    render(<Strategy path="/strategy" notify={vi.fn()} />);

    const changeButton = screen.getByRole("button", { name: "Change" });
    expect(changeButton).toHaveProperty("disabled", true);
    fireEvent.click(changeButton);
    expect(screen.queryByRole("dialog", { name: "Your goal" })).toBeNull();
    expect(patchCalls).toHaveLength(0);

    const retryButton = await screen.findByRole("button", {
      name: "Retry goal load",
    });
    fireEvent.click(retryButton);

    await waitFor(() => expect(changeButton).toHaveProperty("disabled", false));
    expect(objectiveReads).toBe(2);
    fireEvent.click(changeButton);
    fireEvent.change(screen.getByRole("textbox", { name: "Goal" }), {
      target: { value: "Serve more customers" },
    });
    fireEvent.click(screen.getByRole("button", { name: "Save goal" }));

    await waitFor(() => expect(patchCalls).toHaveLength(1));
    expect(JSON.parse(String(patchCalls[0]?.body))).toEqual({
      text: "Serve more customers",
      expectedVersion: 4,
    });
  });

  it("ignores an objective read that completes after a workspace switch", async () => {
    const staleObjective = deferred<{ text: string; version: number } | null>();
    let objectiveReads = 0;
    const patchCalls: RequestInit[] = [];

    planningFetch.mockImplementation((path: string, init?: RequestInit) => {
      if (path === "/api/planning/objective" && !init?.method) {
        objectiveReads += 1;
        return objectiveReads === 1
          ? staleObjective.promise
          : Promise.resolve({ text: "Current workspace goal", version: 8 });
      }
      if (path === "/api/planning/audiences")
        return Promise.resolve({ items: [] });
      if (path === "/api/planning/campaigns")
        return Promise.resolve({ items: [] });
      if (path === "/api/planning/objective" && init?.method === "PATCH") {
        patchCalls.push(init);
        return Promise.resolve({ text: "Updated current goal", version: 9 });
      }
      throw new Error(`Unexpected Planning request: ${path}`);
    });

    const view = render(<Strategy path="/strategy" notify={vi.fn()} />);
    await waitFor(() => expect(objectiveReads).toBe(1));

    setGeneration(2);
    view.rerender(<Strategy path="/strategy" notify={vi.fn()} />);
    await waitFor(() => expect(objectiveReads).toBe(2));
    const changeButton = screen.getByRole("button", { name: "Change" });
    await waitFor(() => expect(changeButton).toHaveProperty("disabled", false));

    await act(async () => {
      staleObjective.resolve({ text: "Stale workspace goal", version: 2 });
      await staleObjective.promise;
    });

    expect(screen.getByText(/Current workspace goal/)).toBeTruthy();
    expect(screen.queryByText(/Stale workspace goal/)).toBeNull();
    fireEvent.click(changeButton);
    expect(screen.getByRole("textbox", { name: "Goal" })).toHaveProperty(
      "value",
      "Current workspace goal",
    );
    fireEvent.change(screen.getByRole("textbox", { name: "Goal" }), {
      target: { value: "Updated current goal" },
    });
    fireEvent.click(screen.getByRole("button", { name: "Save goal" }));

    await waitFor(() => expect(patchCalls).toHaveLength(1));
    expect(JSON.parse(String(patchCalls[0]?.body))).toEqual({
      text: "Updated current goal",
      expectedVersion: 8,
    });
  });
});

describe("Strategy audience loading and creation", () => {
  afterEach(cleanup);

  beforeEach(() => {
    planningFetch.mockReset();
    setGeneration(1);
    setWorkspaceId("workspace-1");
    resetIdempotencyKey();
  });

  it("blocks creation during the initial load and retains loaded audiences when adding one", async () => {
    const audiencePage = deferred<{
      items: Array<{
        id: string;
        label: string;
        version: number;
        active: boolean;
      }>;
    }>();
    const existing = {
      id: "audience-existing",
      label: "Existing audience",
      version: 1,
      active: true,
    };
    const created = {
      id: "audience-created",
      label: "Created audience",
      version: 1,
      active: true,
    };
    planningFetch.mockImplementation((path: string, init?: RequestInit) => {
      if (path === "/api/planning/objective") return Promise.resolve(null);
      if (path === "/api/planning/audiences" && !init?.method)
        return audiencePage.promise;
      if (path === "/api/planning/audiences" && init?.method === "POST")
        return Promise.resolve(created);
      if (path === "/api/planning/campaigns")
        return Promise.resolve({ items: [] });
      throw new Error(`Unexpected Planning request: ${path}`);
    });

    render(<Strategy path="/strategy/new" notify={vi.fn()} />);

    const input = screen.getByRole("textbox", { name: "New audience" });
    const addButton = screen.getByRole("button", { name: "Add audience" });
    expect(input).toHaveProperty("disabled", true);
    expect(addButton).toHaveProperty("disabled", true);
    const form = addButton.closest("form");
    expect(form).not.toBeNull();
    if (form) fireEvent.submit(form);
    expect(
      planningFetch.mock.calls.filter(([, init]) => init?.method === "POST"),
    ).toHaveLength(0);

    await act(async () => {
      audiencePage.resolve({ items: [existing] });
      await audiencePage.promise;
    });
    await waitFor(() => expect(addButton).toHaveProperty("disabled", false));
    expect(screen.getByText("Existing audience", { exact: true })).toBeTruthy();
    fireEvent.change(input, { target: { value: created.label } });
    fireEvent.click(addButton);

    expect(
      await screen.findByText(created.label, { exact: true }),
    ).toBeTruthy();
    expect(screen.getByText(existing.label, { exact: true })).toBeTruthy();
    const createCall = planningFetch.mock.calls.find(
      ([path, init]) =>
        path === "/api/planning/audiences" && init?.method === "POST",
    );
    expect(JSON.parse(String(createCall?.[1]?.body))).toEqual({
      label: created.label,
    });
  });

  it("applies the same loading guard and append behavior in the audience drawer", async () => {
    const audiencePage = deferred<{
      items: Array<{
        id: string;
        label: string;
        version: number;
        active: boolean;
      }>;
    }>();
    const existing = {
      id: "drawer-audience-existing",
      label: "Drawer existing audience",
      version: 1,
      active: true,
    };
    const created = {
      id: "drawer-audience-created",
      label: "Drawer created audience",
      version: 1,
      active: true,
    };
    planningFetch.mockImplementation((path: string, init?: RequestInit) => {
      if (path === "/api/planning/objective") return Promise.resolve(null);
      if (path === "/api/planning/audiences" && !init?.method)
        return audiencePage.promise;
      if (path === "/api/planning/audiences" && init?.method === "POST")
        return Promise.resolve(created);
      if (path === "/api/planning/campaigns")
        return Promise.resolve({ items: [] });
      throw new Error(`Unexpected Planning request: ${path}`);
    });

    render(<Strategy path="/strategy" notify={vi.fn()} />);
    fireEvent.click(screen.getByRole("button", { name: "0 audiences" }));
    const input = screen.getByRole("textbox", { name: "New audience" });
    const addButton = screen.getByRole("button", { name: "Add audience" });
    expect(input).toHaveProperty("disabled", true);
    expect(addButton).toHaveProperty("disabled", true);
    const form = addButton.closest("form");
    expect(form).not.toBeNull();
    if (form) fireEvent.submit(form);
    expect(
      planningFetch.mock.calls.filter(([, init]) => init?.method === "POST"),
    ).toHaveLength(0);

    await act(async () => {
      audiencePage.resolve({ items: [existing] });
      await audiencePage.promise;
    });
    await waitFor(() => expect(addButton).toHaveProperty("disabled", false));
    fireEvent.change(input, { target: { value: created.label } });
    fireEvent.click(addButton);

    expect(
      await screen.findByText(created.label, { exact: true }),
    ).toBeTruthy();
    expect(screen.getByText(existing.label, { exact: true })).toBeTruthy();
  });

  it("lets only the newest same-workspace load apply audiences, errors, and loading state", async () => {
    const oldAudiencePage = deferred<{
      items: Array<{
        id: string;
        label: string;
        version: number;
        active: boolean;
      }>;
    }>();
    const middleAudiencePage = deferred<{
      items: Array<{
        id: string;
        label: string;
        version: number;
        active: boolean;
      }>;
    }>();
    const newestAudiencePage = deferred<{
      items: Array<{
        id: string;
        label: string;
        version: number;
        active: boolean;
      }>;
    }>();
    let audienceReads = 0;
    planningFetch.mockImplementation((path: string, init?: RequestInit) => {
      if (path === "/api/planning/objective")
        return Promise.resolve({ text: "Current goal", version: 8 });
      if (path === "/api/planning/campaigns")
        return Promise.resolve({ items: [] });
      if (path === "/api/planning/audiences" && !init?.method) {
        audienceReads += 1;
        const page = [
          oldAudiencePage.promise,
          middleAudiencePage.promise,
          newestAudiencePage.promise,
        ][audienceReads - 1];
        if (!page) throw new Error("Unexpected additional audience read");
        return page;
      }
      throw new Error(`Unexpected Planning request: ${path}`);
    });

    const view = render(<Strategy path="/strategy/new" notify={vi.fn()} />);
    await waitFor(() => expect(audienceReads).toBe(1));
    view.rerender(<Strategy path="/strategy" notify={vi.fn()} />);
    await waitFor(() => expect(audienceReads).toBe(2));
    view.rerender(<Strategy path="/strategy/new" notify={vi.fn()} />);
    await waitFor(() => expect(audienceReads).toBe(3));
    const input = screen.getByRole("textbox", { name: "New audience" });
    expect(input).toHaveProperty("disabled", true);

    await act(async () => {
      middleAudiencePage.resolve({
        items: [
          {
            id: "audience-middle",
            label: "Middle load audience",
            version: 1,
            active: true,
          },
        ],
      });
      await middleAudiencePage.promise;
    });
    expect(input).toHaveProperty("disabled", true);
    expect(screen.queryByText("Middle load audience")).toBeNull();

    await act(async () => {
      newestAudiencePage.resolve({
        items: [
          {
            id: "audience-newest",
            label: "Newest load audience",
            version: 1,
            active: true,
          },
        ],
      });
      await newestAudiencePage.promise;
    });
    await waitFor(() => expect(input).toHaveProperty("disabled", false));
    expect(
      screen.getByText("Newest load audience", { exact: true }),
    ).toBeTruthy();

    await act(async () => {
      oldAudiencePage.reject(new Error("Stale audience load failed."));
      await Promise.resolve();
    });
    expect(
      screen.getByText("Newest load audience", { exact: true }),
    ).toBeTruthy();
    expect(screen.queryByText("Stale audience load failed.")).toBeNull();
    expect(screen.queryByRole("alert")).toBeNull();
    expect(input).toHaveProperty("disabled", false);
  });

  it("keeps the form disabled when an older workspace load finishes before the latest load", async () => {
    const staleAudiencePage = deferred<{
      items: Array<{
        id: string;
        label: string;
        version: number;
        active: boolean;
      }>;
    }>();
    const currentAudiencePage = deferred<{
      items: Array<{
        id: string;
        label: string;
        version: number;
        active: boolean;
      }>;
    }>();
    let audienceReads = 0;
    planningFetch.mockImplementation((path: string, init?: RequestInit) => {
      if (path === "/api/planning/objective") return Promise.resolve(null);
      if (path === "/api/planning/campaigns")
        return Promise.resolve({ items: [] });
      if (path === "/api/planning/audiences" && !init?.method) {
        audienceReads += 1;
        return audienceReads === 1
          ? staleAudiencePage.promise
          : currentAudiencePage.promise;
      }
      throw new Error(`Unexpected Planning request: ${path}`);
    });

    const view = render(<Strategy path="/strategy/new" notify={vi.fn()} />);
    const input = screen.getByRole("textbox", { name: "New audience" });
    await waitFor(() => expect(audienceReads).toBe(1));
    expect(input).toHaveProperty("disabled", true);

    setGeneration(2);
    view.rerender(<Strategy path="/strategy/new" notify={vi.fn()} />);
    await waitFor(() => expect(audienceReads).toBe(2));

    await act(async () => {
      staleAudiencePage.resolve({
        items: [
          {
            id: "audience-stale",
            label: "Stale workspace audience",
            version: 1,
            active: true,
          },
        ],
      });
      await staleAudiencePage.promise;
    });
    expect(input).toHaveProperty("disabled", true);
    expect(screen.queryByText("Stale workspace audience")).toBeNull();

    await act(async () => {
      currentAudiencePage.resolve({
        items: [
          {
            id: "audience-current",
            label: "Current workspace audience",
            version: 1,
            active: true,
          },
        ],
      });
      await currentAudiencePage.promise;
    });
    await waitFor(() => expect(input).toHaveProperty("disabled", false));
    expect(
      screen.getByText("Current workspace audience", { exact: true }),
    ).toBeTruthy();
    expect(screen.queryByText("Stale workspace audience")).toBeNull();
  });

  it("does not let a same-workspace read started during creation erase the created audience", async () => {
    const staleAudiencePage = deferred<{
      items: Array<{
        id: string;
        label: string;
        version: number;
        active: boolean;
      }>;
    }>();
    const createAudience = deferred<{
      id: string;
      label: string;
      version: number;
      active: boolean;
    }>();
    let audienceReads = 0;
    const created = {
      id: "audience-created-during-load",
      label: "Created during load",
      version: 1,
      active: true,
    };
    planningFetch.mockImplementation((path: string, init?: RequestInit) => {
      if (path === "/api/planning/objective") return Promise.resolve(null);
      if (path === "/api/planning/campaigns")
        return Promise.resolve({ items: [] });
      if (path === "/api/planning/audiences" && init?.method === "POST")
        return createAudience.promise;
      if (path === "/api/planning/audiences" && !init?.method) {
        audienceReads += 1;
        return audienceReads === 1
          ? Promise.resolve({ items: [] })
          : staleAudiencePage.promise;
      }
      throw new Error(`Unexpected Planning request: ${path}`);
    });

    const view = render(<Strategy path="/strategy/new" notify={vi.fn()} />);
    const input = screen.getByRole("textbox", { name: "New audience" });
    const addButton = screen.getByRole("button", { name: "Add audience" });
    await waitFor(() => expect(addButton).toHaveProperty("disabled", false));
    fireEvent.change(input, { target: { value: created.label } });
    fireEvent.click(addButton);
    await waitFor(() =>
      expect(
        planningFetch.mock.calls.some(
          ([path, init]) =>
            path === "/api/planning/audiences" && init?.method === "POST",
        ),
      ).toBe(true),
    );

    view.rerender(<Strategy path="/strategy" notify={vi.fn()} />);
    await waitFor(() => expect(audienceReads).toBe(2));
    view.rerender(<Strategy path="/strategy/new" notify={vi.fn()} />);
    await waitFor(() => expect(audienceReads).toBe(3));
    await act(async () => {
      createAudience.resolve(created);
      await createAudience.promise;
    });
    await act(async () => {
      staleAudiencePage.resolve({ items: [] });
      await staleAudiencePage.promise;
    });

    expect(
      await screen.findByText(created.label, { exact: true }),
    ).toBeTruthy();
    expect(screen.queryByRole("alert")).toBeNull();
  });

  it("does not let a same-workspace read failure hide a successfully created audience", async () => {
    const staleAudiencePage = deferred<{
      items: Array<{
        id: string;
        label: string;
        version: number;
        active: boolean;
      }>;
    }>();
    const createAudience = deferred<{
      id: string;
      label: string;
      version: number;
      active: boolean;
    }>();
    let audienceReads = 0;
    const created = {
      id: "audience-created-before-failed-load",
      label: "Created before failed load",
      version: 1,
      active: true,
    };
    planningFetch.mockImplementation((path: string, init?: RequestInit) => {
      if (path === "/api/planning/objective") return Promise.resolve(null);
      if (path === "/api/planning/campaigns")
        return Promise.resolve({ items: [] });
      if (path === "/api/planning/audiences" && init?.method === "POST")
        return createAudience.promise;
      if (path === "/api/planning/audiences" && !init?.method) {
        audienceReads += 1;
        return audienceReads === 1
          ? Promise.resolve({ items: [] })
          : staleAudiencePage.promise;
      }
      throw new Error(`Unexpected Planning request: ${path}`);
    });

    const view = render(<Strategy path="/strategy/new" notify={vi.fn()} />);
    const input = screen.getByRole("textbox", { name: "New audience" });
    const addButton = screen.getByRole("button", { name: "Add audience" });
    await waitFor(() => expect(addButton).toHaveProperty("disabled", false));
    fireEvent.change(input, { target: { value: created.label } });
    fireEvent.click(addButton);
    await waitFor(() =>
      expect(
        planningFetch.mock.calls.some(
          ([path, init]) =>
            path === "/api/planning/audiences" && init?.method === "POST",
        ),
      ).toBe(true),
    );

    view.rerender(<Strategy path="/strategy" notify={vi.fn()} />);
    await waitFor(() => expect(audienceReads).toBe(2));
    view.rerender(<Strategy path="/strategy/new" notify={vi.fn()} />);
    await waitFor(() => expect(audienceReads).toBe(3));
    await act(async () => {
      createAudience.resolve(created);
      await createAudience.promise;
    });
    await act(async () => {
      staleAudiencePage.reject(new Error("Stale audience read failed."));
      await Promise.resolve();
    });

    expect(
      await screen.findByText(created.label, { exact: true }),
    ).toBeTruthy();
    expect(screen.queryByRole("alert")).toBeNull();
  });
});

describe("Planner angle pagination", () => {
  afterEach(cleanup);

  beforeEach(() => {
    sessionStorage.clear();
    planningFetch.mockReset();
    setGeneration(1);
    setWorkspaceId("workspace-1");
    resetIdempotencyKey();
  });

  const audienceA = {
    id: "audience-a",
    label: "Audience A",
    version: 1,
    active: true,
  };
  const audienceB = {
    id: "audience-b",
    label: "Audience B",
    version: 1,
    active: true,
  };
  const campaignPath = "/api/planning/campaigns/campaign-1";

  function angle(id: string, name = id) {
    return {
      id,
      name,
      description: `${name} description`,
      version: 1,
      active: true,
    };
  }

  function campaign(overrides: Record<string, unknown> = {}) {
    return {
      id: "campaign-1",
      version: 1,
      state: "draft",
      audienceId: audienceA.id,
      objectiveText: "Goal",
      channel: null,
      format: null,
      pace: null,
      spokenCaptions: null,
      currentStep: 1,
      reviewBriefId: null,
      angleIds: [],
      accountRefs: [],
      ...overrides,
    };
  }

  function readPath(path: string) {
    return new URL(path, "http://localhost");
  }

  it("mounts verified suggestion acceptance without saving or replacing dirty campaign angle choices", async () => {
    const aid = "10000000-0000-4000-8000-000000000001",
      rid = "10000000-0000-4000-8000-000000000002",
      resultId = "10000000-0000-4000-8000-000000000003",
      acceptedId = "20000000-0000-4000-8000-000000000001";
    const request = {
      id: rid,
      kind: "angle_suggestion",
      audienceId: aid,
      state: "succeeded",
      version: 1,
      attempt: 1,
      errorCode: null,
      resultId,
      canRetry: false,
      canCancel: false,
      createdAt: "2026-12-17T00:00:00Z",
    };
    let accepted = false;
    planningFetch.mockImplementation(
      async (path: string, init?: RequestInit) => {
        if (path.endsWith("/accept")) {
          accepted = true;
          return { resultId, audienceId: aid, angleIds: [acceptedId] };
        }
        if (path === campaignPath)
          return campaign({ audienceId: aid, angleIds: ["existing-a"] });
        if (path === "/api/planning/audiences")
          return { items: [{ ...audienceA, id: aid }] };
        if (path === "/api/planning/objective")
          return { text: "Goal", version: 1 };
        if (path.startsWith("/api/planning/angles?"))
          return {
            items: [
              angle("existing-a", "Selected existing"),
              angle("existing-b", "Dirty selected"),
            ],
            nextCursor: null,
          };
        if (path.startsWith("/api/planning/angle-suggestions?"))
          return { items: [request] };
        if (path === `/api/planning/requests/${rid}`) return request;
        if (path === `/api/planning/suggestion-results/${resultId}`)
          return {
            id: resultId,
            requestId: rid,
            audienceId: aid,
            adapterId: "Controlled provenance",
            modelId: "Controlled model",
            suggestions: Array.from({ length: 5 }, (_, index) => ({
              index,
              name: `Suggestion ${index}`,
              description: `Description ${index}`,
              acceptedAngle:
                accepted && index === 0
                  ? {
                      ...angle(acceptedId, "Accepted current angle"),
                      provenance: "provider",
                    }
                  : null,
            })),
          };
        throw Error(
          `Unexpected mounted suggestion path ${path} ${init?.method}`,
        );
      },
    );
    render(<Strategy path="/strategy/campaign/campaign-1" notify={vi.fn()} />);
    fireEvent.click(
      await screen.findByRole("checkbox", { name: /Dirty selected/ }),
    );
    fireEvent.change(screen.getByRole("textbox", { name: "Angle name" }), {
      target: { value: "Unsaved manual angle" },
    });
    fireEvent.click(
      await screen.findByRole("button", { name: "Open angle request" }),
    );
    fireEvent.click(
      await screen.findByRole("button", { name: "Read verified suggestions" }),
    );
    fireEvent.click(await screen.findByLabelText("Accept suggestion 1"));
    fireEvent.click(
      screen.getByRole("button", { name: "Accept selected angles" }),
    );
    const offered = await screen.findByRole("checkbox", {
      name: /Accepted current angle/,
    });
    expect(offered).toHaveProperty("checked", false);
    expect(
      screen.getByRole("checkbox", { name: /Selected existing/ }),
    ).toHaveProperty("checked", true);
    expect(
      screen.getByRole("checkbox", { name: /Dirty selected/ }),
    ).toHaveProperty("checked", true);
    expect(screen.getByDisplayValue("Unsaved manual angle")).toBeTruthy();
    expect(
      planningFetch.mock.calls.filter(([, init]) => init?.method),
    ).toHaveLength(1);
    const row = offered.closest(".info-row");
    expect(row).not.toBeNull();
    expect(
      within(row as HTMLElement).getByRole("button", { name: "Edit angle" }),
    ).toBeTruthy();
  });

  it.each([
    "delayedFirstPage",
    "staleArchive",
    "heldRefresh",
    "heldRefreshEdit",
  ])(
    "preserves existing angle pages and fresh accepted lifecycle for %s",
    async (mode) => {
      const aid = "10000000-0000-4000-8000-000000000001",
        rid = "10000000-0000-4000-8000-000000000002",
        resultId = "10000000-0000-4000-8000-000000000003",
        acceptedId = "20000000-0000-4000-8000-000000000001";
      const request = {
        id: rid,
        kind: "angle_suggestion",
        audienceId: aid,
        state: "succeeded",
        version: 1,
        attempt: 1,
        errorCode: null,
        resultId,
        canRetry: false,
        canCancel: false,
        createdAt: "2026-12-17T00:00:00Z",
      };
      let accepted = false;
      const held = deferred<{
          items: ReturnType<typeof angle>[];
          nextCursor: string;
        }>(),
        firstPage = {
          items: [
            angle("existing-a", "Selected existing"),
            angle("existing-b", "Other choice"),
          ],
          nextCursor: "cursor-a",
        };
      const heldResult = deferred<unknown>();
      let resultReads = 0;
      let capturedResult: unknown;
      let page = 0,
        archived = false,
        edited = false;
      const current = () => ({
        ...angle(
          acceptedId,
          edited ? "Edited accepted angle" : "Accepted current angle",
        ),
        version: archived || edited ? 2 : 1,
        provenance: "provider",
        active: !archived,
        audienceId: aid,
      });
      planningFetch.mockImplementation(
        async (path: string, init?: RequestInit) => {
          if (
            path === `/api/planning/angles/${acceptedId}` &&
            init?.method === "PATCH"
          ) {
            edited = true;
            return current();
          }
          if (path.endsWith("/accept")) {
            accepted = true;
            return { resultId, audienceId: aid, angleIds: [acceptedId] };
          }
          if (path.endsWith("/archive")) {
            archived = true;
            return current();
          }
          if (path === campaignPath)
            return campaign({ audienceId: aid, angleIds: ["existing-a"] });
          if (path === "/api/planning/audiences")
            return { items: [{ ...audienceA, id: aid }] };
          if (path === "/api/planning/objective")
            return { text: "Goal", version: 1 };
          if (path.startsWith("/api/planning/angles?")) {
            page++;
            if (page === 1 && mode === "delayedFirstPage") return held.promise;
            return { ...firstPage, items: firstPage.items };
          }
          if (path.startsWith("/api/planning/angle-suggestions?"))
            return { items: [request] };
          if (path === `/api/planning/requests/${rid}`) return request;
          if (path === `/api/planning/suggestion-results/${resultId}`) {
            const value = {
              id: resultId,
              requestId: rid,
              audienceId: aid,
              adapterId: "test",
              modelId: "angle",
              suggestions: Array.from({ length: 5 }, (_, index) => ({
                index,
                name: `Suggestion ${index}`,
                description: `Description ${index}`,
                acceptedAngle: accepted && index === 0 ? current() : null,
              })),
            };
            resultReads++;
            if (mode.startsWith("heldRefresh") && resultReads === 3) {
              capturedResult = value;
              return heldResult.promise;
            }
            return value;
          }
          throw Error(`unexpected request ${path}`);
        },
      );
      render(
        <Strategy path="/strategy/campaign/campaign-1" notify={vi.fn()} />,
      );
      const click = async (name: string) => {
        fireEvent.click(await screen.findByRole("button", { name }));
      };
      await click("Open angle request");
      await click("Read verified suggestions");
      fireEvent.click(await screen.findByLabelText("Accept suggestion 1"));
      const acceptButton = screen.getByRole("button", {
        name: "Accept selected angles",
      });
      expect(acceptButton).toHaveProperty("disabled", false);
      fireEvent.click(acceptButton);
      const offered = await screen.findByRole("checkbox", {
        name: /Accepted current angle/,
      });
      if (mode === "delayedFirstPage") {
        await act(async () => held.resolve(firstPage));
        const selected = screen.queryByRole("checkbox", {
          name: /Selected existing/,
        });
        const more = screen.queryByRole("button", { name: "Load more angles" });

        expect(selected).toHaveProperty("checked", true);
        expect(more).toBeTruthy();
        expect(page).toBe(1);
      } else {
        if (mode.startsWith("heldRefresh")) {
          await click("Refresh accepted angles in the angle list");
          await waitFor(() => expect(resultReads).toBe(3));
        }
        if (mode === "heldRefreshEdit") {
          fireEvent.click(
            within(offered.closest(".info-row") as HTMLElement).getByRole(
              "button",
              { name: "Edit angle" },
            ),
          );
          const editor = screen.getByRole("form", {
            name: "Edit angle Accepted current angle",
          });
          fireEvent.change(
            within(editor).getByRole("textbox", { name: "Angle name" }),
            { target: { value: "Edited accepted angle" } },
          );
          fireEvent.submit(editor);
          await waitFor(() => expect(page).toBe(2));
          await screen.findByRole("checkbox", {
            name: /Edited accepted angle/,
          });
          await act(async () => heldResult.resolve(capturedResult));
          expect(
            screen.getByRole("checkbox", { name: /Edited accepted angle/ }),
          ).toHaveProperty("disabled", false);
          expect(
            screen.queryByRole("checkbox", { name: /Accepted current angle/ }),
          ).toBeNull();
          return;
        }
        fireEvent.click(
          within(offered.closest(".info-row") as HTMLElement).getByRole(
            "button",
            {
              name: "Archive angle",
            },
          ),
        );
        await click("Confirm archive");
        await waitFor(() => expect(page).toBe(2));
        await act(async () => {});
        const first = screen.queryByRole("checkbox", {
          name: /Accepted current angle/,
        });
        expect(!first || first.hasAttribute("disabled")).toBe(true);

        if (mode === "heldRefresh")
          await act(async () => heldResult.resolve(capturedResult));
        else await click("Refresh accepted angles in the angle list");
        await act(async () => {});
        expect(resultReads).toBe(3);
        const resumed = screen.queryByRole("checkbox", {
          name: /Accepted current angle/,
        });

        expect(!resumed || resumed.hasAttribute("disabled")).toBe(true);
      }
    },
  );
  function hasListItemContaining(value: string) {
    return screen
      .getAllByRole("listitem")
      .some((item) => item.textContent?.includes(value));
  }

  it("reads retained research and offers explicit owner recovery in the mounted planner", async () => {
    researchHarness.enabled = true;
    planningFetch.mockImplementation((path: string) => {
      if (path === campaignPath) return Promise.resolve(campaign());
      if (path === `${campaignPath}/research`)
        return Promise.resolve({
          campaignId: "campaign-1",
          campaignVersion: 1,
          researchEpoch: 4,
          use: {
            version: 4,
            opportunityId: "opportunity",
            opportunityVersion: 2,
            insightId: "insight",
            insightVersion: 3,
            audienceId: audienceA.id,
            audienceVersion: 1,
            state: "stale",
            available: false,
          },
        });
      if (path === "/api/planning/audiences")
        return Promise.resolve({ items: [audienceA] });
      if (path === "/api/planning/objective")
        return Promise.resolve({ text: "Goal", version: 1 });
      if (path.startsWith("/api/planning/angles?"))
        return Promise.resolve({ items: [], nextCursor: null });
      throw new Error(`Unexpected request ${path}`);
    });
    render(<Strategy path="/strategy/campaign/campaign-1" notify={vi.fn()} />);
    await screen.findByText("Research use is stale.");
    fireEvent.click(screen.getByRole("button", { name: "Detach research" }));
    await screen.findByRole("dialog", {
      name: "Detach research from this campaign?",
    });
    fireEvent.click(screen.getByRole("button", { name: "Keep research" }));
    expect(
      planningFetch.mock.calls.filter(([, init]) => init?.method === "POST"),
    ).toHaveLength(0);
  });

  it("preserves mounted unsaved angle input and resumes campaign saves with the confirmed detached version", async () => {
    researchHarness.enabled = true;
    let saved = campaign();
    let selectedUse: Record<string, unknown> | null = {
      version: 1,
      opportunityId: "opportunity",
      opportunityVersion: 1,
      insightId: "insight",
      insightVersion: 1,
      audienceId: audienceA.id,
      audienceVersion: 1,
      state: "revoked",
      available: false,
    };
    const patches: Record<string, unknown>[] = [];
    const heldDetach = deferred<unknown>();
    planningFetch.mockImplementation(
      async (path: string, init?: RequestInit) => {
        if (path === campaignPath) {
          if (init?.method === "PATCH") {
            const body = JSON.parse(String(init.body));
            patches.push(body);
            saved = { ...saved, ...body, version: saved.version + 1 };
          }
          return saved;
        }
        if (path === `${campaignPath}/research`) {
          if (init?.method === "POST") {
            selectedUse = null;
            saved = { ...saved, version: saved.version + 1 };
            return heldDetach.promise;
          }
          return {
            campaignId: saved.id,
            campaignVersion: saved.version,
            researchEpoch: selectedUse ? 1 : 2,
            use: selectedUse,
          };
        }
        if (path === "/api/planning/audiences") return { items: [audienceA] };
        if (path === "/api/planning/objective")
          return { text: "Goal", version: 1 };
        if (path.startsWith("/api/planning/angles?"))
          return { items: [], nextCursor: null };
        throw new Error(`Unexpected request ${path}`);
      },
    );
    render(<Strategy path="/strategy/campaign/campaign-1" notify={vi.fn()} />);
    await screen.findByText("Research use is revoked.");
    const name = screen.getByLabelText("Angle name");
    fireEvent.change(name, { target: { value: "Unsaved angle" } });
    expect(
      (
        screen.getByRole("button", {
          name: "Detach research",
        }) as HTMLButtonElement
      ).disabled,
    ).toBe(true);
    fireEvent.click(screen.getByRole("button", { name: "Refresh research" }));
    await waitFor(() =>
      expect(
        (
          screen.getByRole("button", {
            name: "Refresh research",
          }) as HTMLButtonElement
        ).disabled,
      ).toBe(false),
    );
    expect((name as HTMLInputElement).value).toBe("Unsaved angle");
    fireEvent.change(name, { target: { value: "" } });
    fireEvent.click(screen.getByRole("button", { name: "Detach research" }));
    fireEvent.click(screen.getByRole("button", { name: "Confirm detach" }));
    await screen.findByText(/A research detach is unresolved/);
    fireEvent.click(screen.getByRole("button", { name: /2.*Where it runs/ }));
    expect(patches).toHaveLength(0);
    await act(async () =>
      heldDetach.resolve({
        campaignId: saved.id,
        campaignVersion: saved.version,
        researchEpoch: 2,
        use: null,
      }),
    );
    await screen.findByText("No research link is selected.");
    await screen.findByText(/Research detached/);
    fireEvent.click(screen.getByRole("button", { name: /2.*Where it runs/ }));
    await waitFor(() => expect(patches).toHaveLength(1));
    expect(patches[0]?.expectedVersion).toBe(2);
  });

  function mountResearch(current: {
    state: "review" | "draft";
    reason?: string;
    member?: boolean;
    heldAngle?: Promise<unknown>;
  }) {
    researchHarness.enabled = true;
    researchHarness.role = current.member ? "member" : "owner";
    const reviewing = current.state === "review";
    const saved = campaign({
      state: current.state,
      currentStep: current.heldAngle ? 1 : 5,
      version: current.reason === "staleBrief" ? 3 : 2,
      reviewBriefId: reviewing ? "brief-1" : null,
    });
    planningFetch.mockImplementation(
      async (path: string, init?: RequestInit) => {
        if (path === campaignPath) return saved;
        if (path === `${campaignPath}/research`) {
          if (current.reason === "failed")
            throw Error("Initial research read failed.");
          return {
            campaignId: saved.id,
            campaignVersion: current.reason === "changed" ? 3 : saved.version,
            researchEpoch: 1,
            use: ["stale", "revoked", "unavailable"].includes(
              current.reason ?? "",
            )
              ? {
                  version: 1,
                  opportunityId: "opportunity",
                  opportunityVersion: 1,
                  insightId: "insight",
                  insightVersion: 1,
                  audienceId: audienceA.id,
                  audienceVersion: 1,
                  state:
                    current.reason === "unavailable"
                      ? "current"
                      : current.reason,
                  available: false,
                }
              : null,
          };
        }
        if (path === "/api/planning/briefs/brief-1") {
          if (current.reason === "noBrief") throw Error("Brief read failed.");
          return {
            id: "brief-1",
            campaignId: saved.id,
            revision: 1,
            sourceCampaignVersion: 1,
            schemaVersion: 1,
            snapshot: {
              objective: { text: "Frozen goal", version: 1 },
              audience: audienceA,
              angles: [],
              accounts: [],
              channel: "paid",
              format: "video",
              pace: "normal",
              spokenCaptions: false,
            },
          };
        }
        if (path === `${campaignPath}/approve`)
          return { campaign: { ...saved, state: "approved", version: 3 } };
        if (path === "/api/planning/audiences") return { items: [audienceA] };
        if (path === "/api/planning/objective")
          return { text: "Goal", version: 1 };
        if (path.startsWith("/api/planning/angles?"))
          return { items: [], nextCursor: null };
        if (path === "/api/planning/angles" && init?.method === "POST")
          return current.heldAngle;
        throw Error(`Unexpected planner request ${path}`);
      },
    );
    return render(
      <Strategy path="/strategy/campaign/campaign-1" notify={vi.fn()} />,
    );
  }
  it.each([
    "stale",
    "revoked",
    "unavailable",
    "changed",
    "failed",
    "noBrief",
    "staleBrief",
    "member",
  ])("withholds approval with %s research or authority", async (reason) => {
    mountResearch({ state: "review", reason, member: reason === "member" });
    await screen.findByText(
      reason === "noBrief" ? "Brief read failed." : /Immutable brief revision/,
    );
    const approve = screen.getByRole("button", { name: "Approve brief" });
    expect(approve).toHaveProperty("disabled", true);
    fireEvent.click(approve);
    expect(
      planningFetch.mock.calls.some(([, init]) => init?.method === "POST"),
    ).toBe(false);
    expect(screen.getByRole("button", { name: "Revise" })).toHaveProperty(
      "disabled",
      false,
    );
  });
  it("allows the owner to approve a matching brief with current no-link readback", async () => {
    mountResearch({ state: "review" });
    await screen.findByText(/Immutable brief revision/);
    await screen.findByText("No research link is selected.");
    fireEvent.click(screen.getByRole("button", { name: "Approve brief" }));
    await screen.findByText("Brief approved");
    expect(
      planningFetch.mock.calls.filter(
        ([path]) => path === `${campaignPath}/approve`,
      ),
    ).toHaveLength(1);
  });
  it("withholds the save and review sequence when research is revoked", async () => {
    mountResearch({ state: "draft", reason: "revoked" });
    await screen.findByText("Research use is revoked.");
    const submit = screen.getByRole("button", {
      name: "Submit brief for review",
    });
    expect(submit).toHaveProperty("disabled", true);
    fireEvent.click(submit);
    expect(planningFetch.mock.calls.some(([, init]) => init?.method)).toBe(
      false,
    );
    expect(screen.getByRole("button", { name: "Save draft" })).toHaveProperty(
      "disabled",
      false,
    );
  });
  it("keeps same-audience readback locked until a pending angle creation finishes", async () => {
    const held = deferred<unknown>();
    mountResearch({
      state: "draft",
      reason: "failed",
      heldAngle: held.promise,
    });
    await screen.findByText("Initial research read failed.");
    const name = screen.getByLabelText("Angle name");
    fireEvent.change(name, { target: { value: "Saving this angle" } });
    const add = screen.getByRole("button", { name: "Add angle" });
    fireEvent.click(add);
    const reload = screen.getByRole("button", {
      name: "Reload current campaign",
    });
    expect(reload).toHaveProperty("disabled", true);
    expect(name).toHaveProperty("disabled", true);
    fireEvent.click(reload);
    fireEvent.click(add);
    expect(
      planningFetch.mock.calls.filter(
        ([path]) => path === "/api/planning/angles",
      ),
    ).toHaveLength(1);
    await act(async () => held.resolve({ id: "added" }));
    await waitFor(() => expect(reload).toHaveProperty("disabled", false));
    expect(name).toHaveProperty("disabled", false);
    expect(name).toHaveProperty("value", "");
  });

  function prepareReview(afterSave?: Promise<unknown>) {
    researchHarness.enabled = true;
    workspaceRequest.mockReset();
    workspaceRequest.mockResolvedValue({
      workspaceId: "workspace-1",
      revision: 9,
    });
    const writes: RequestInit[] = [];
    let version = 1;
    planningFetch.mockImplementation((path: string, init?: RequestInit) => {
      if (path === `${campaignPath}/research`) {
        if (version > 1 && afterSave) return afterSave;
        return Promise.resolve({
          campaignId: "campaign-1",
          campaignVersion: version,
          researchEpoch: 0,
          use: null,
        });
      }
      if (path === campaignPath) {
        if (init?.method === "PATCH") version += 1;
        return Promise.resolve(campaign({ version, currentStep: 5 }));
      }
      if (path === "/api/planning/audiences")
        return Promise.resolve({ items: [audienceA] });
      if (path === "/api/planning/objective")
        return Promise.resolve({ text: "Goal", version: 1 });
      if (path.startsWith("/api/planning/angles?"))
        return Promise.resolve({ items: [], nextCursor: null });
      if (path === `${campaignPath}/review`) {
        if (!init) throw new Error("Review request is missing its options.");
        writes.push(init);
        return Promise.reject(new Error("Review dependency unavailable."));
      }
      throw new Error(`Unexpected Planning request: ${path}`);
    });
    return writes;
  }

  it.each(["current", "failed", "newer", "revoked"])(
    "waits for the post-save research result before review when %s",
    async (outcome) => {
      const fresh = deferred<unknown>();
      const writes = prepareReview(fresh.promise);
      render(
        <Strategy path="/strategy/campaign/campaign-1" notify={vi.fn()} />,
      );
      await screen.findByText("No research link is selected.");
      const submit = screen.getByRole("button", {
        name: "Submit brief for review",
      });
      await act(async () => fireEvent.click(submit));
      await waitFor(() => expect(workspaceRequest).toHaveBeenCalledTimes(1));
      expect(writes).toHaveLength(0);
      await act(async () => {
        if (outcome === "failed")
          fresh.reject(new Error("New research read failed."));
        else
          fresh.resolve({
            campaignId: "campaign-1",
            campaignVersion: outcome === "newer" ? 3 : 2,
            researchEpoch: 0,
            use:
              outcome === "revoked"
                ? {
                    version: 1,
                    opportunityId: "o",
                    opportunityVersion: 1,
                    insightId: "i",
                    insightVersion: 1,
                    audienceId: audienceA.id,
                    audienceVersion: 1,
                    state: "revoked",
                    available: false,
                  }
                : null,
          });
      });
      expect(writes).toHaveLength(outcome === "current" ? 1 : 0);
      expect(
        planningFetch.mock.calls.filter(
          ([path]) => path === `${campaignPath}/research`,
        ),
      ).toHaveLength(2);
      expect(screen.queryByText("Loading research use…")).toBeNull();
    },
  );

  it.each([0, 9])(
    "submits the current Brand revision %i with the saved campaign version",
    async (revision) => {
      const writes = prepareReview();
      workspaceRequest.mockResolvedValue({
        workspaceId: "workspace-1",
        revision,
      });
      render(
        <Strategy path="/strategy/campaign/campaign-1" notify={vi.fn()} />,
      );
      await screen.findByText("No research link is selected.");
      fireEvent.click(
        await screen.findByRole("button", { name: "Submit brief for review" }),
      );
      await screen.findByText("Review dependency unavailable.");
      expect(workspaceRequest).toHaveBeenCalledWith(
        "/api/brand/:workspaceId/profile",
      );
      expect(writes).toHaveLength(1);
      expect(JSON.parse(String(writes[0]?.body))).toEqual({
        expectedVersion: 2,
        brandRef: { kind: "current", expectedKnowledgeRevision: revision },
      });
    },
  );

  it("does not submit review if the Brand read fails, and fetches again on explicit retry", async () => {
    const writes = prepareReview();
    workspaceRequest.mockRejectedValueOnce(
      new Error("Brand kit temporarily unavailable."),
    );
    render(<Strategy path="/strategy/campaign/campaign-1" notify={vi.fn()} />);
    await screen.findByText("No research link is selected.");
    const submit = await screen.findByRole("button", {
      name: "Submit brief for review",
    });
    fireEvent.click(submit);
    await screen.findByText("Brand kit temporarily unavailable.");
    expect(writes).toHaveLength(0);
    await waitFor(() => expect(submit).toHaveProperty("disabled", false));
    workspaceRequest.mockResolvedValue({
      workspaceId: "workspace-1",
      revision: 10,
    });
    fireEvent.click(submit);
    await waitFor(() => expect(writes).toHaveLength(1));
    expect(JSON.parse(String(writes[0]?.body))).toMatchObject({
      expectedVersion: 3,
      brandRef: { kind: "current", expectedKnowledgeRevision: 10 },
    });
  });

  it.each([
    { workspaceId: "workspace-2", revision: 9 },
    { workspaceId: "workspace-1", revision: -1 },
    { workspaceId: "workspace-1", revision: 1.5 },
    { workspaceId: "workspace-1", revision: "9" },
  ])(
    "rejects an invalid or differently scoped Brand profile: %j",
    async (profile) => {
      const writes = prepareReview();
      workspaceRequest.mockResolvedValue(profile);
      render(
        <Strategy path="/strategy/campaign/campaign-1" notify={vi.fn()} />,
      );
      await screen.findByText("No research link is selected.");
      fireEvent.click(
        await screen.findByRole("button", { name: "Submit brief for review" }),
      );
      await screen.findByText(
        "The current Brand kit could not be loaded. Try again.",
      );
      expect(writes).toHaveLength(0);
    },
  );

  it("does not post a late Brand result after the selected workspace changes", async () => {
    const writes = prepareReview();
    const pending = deferred<{ workspaceId: string; revision: number }>();
    workspaceRequest.mockReturnValue(pending.promise);
    const view = render(
      <Strategy path="/strategy/campaign/campaign-1" notify={vi.fn()} />,
    );
    await screen.findByText("No research link is selected.");
    const submit = await screen.findByRole("button", {
      name: "Submit brief for review",
    });
    fireEvent.click(submit);
    await waitFor(() => expect(workspaceRequest).toHaveBeenCalledOnce());
    fireEvent.click(submit);
    expect(workspaceRequest).toHaveBeenCalledOnce();
    setGeneration(2);
    setWorkspaceId("workspace-2");
    view.rerender(
      <Strategy path="/strategy/campaign/campaign-1" notify={vi.fn()} />,
    );
    await act(async () =>
      pending.resolve({ workspaceId: "workspace-1", revision: 9 }),
    );
    expect(writes).toHaveLength(0);
    expect(screen.queryByText("Review dependency unavailable.")).toBeNull();
  });

  it("shows a direct-to-review preview in saved ID order and loads only on request", async () => {
    const selectedIds = ["older-second", "first", "unavailable-legacy"];
    const angleReads: URL[] = [];
    planningFetch.mockImplementation((path: string, init?: RequestInit) => {
      if (path === campaignPath)
        return Promise.resolve(
          campaign({ currentStep: 5, angleIds: selectedIds }),
        );
      if (path === "/api/planning/audiences")
        return Promise.resolve({ items: [audienceA] });
      if (path === "/api/planning/objective")
        return Promise.resolve({ text: "Goal", version: 1 });
      if (path.startsWith("/api/planning/angles?") && !init?.method) {
        const url = readPath(path);
        angleReads.push(url);
        if (angleReads.length === 1)
          return Promise.resolve({
            items: [angle("first", "First")],
            nextCursor: "older-cursor",
          });
        if (angleReads.length === 2) {
          expect(url.searchParams.get("cursor")).toBe("older-cursor");
          return Promise.resolve({
            items: [angle("older-second", "Second")],
            nextCursor: null,
          });
        }
      }
      throw new Error(`Unexpected Planning request: ${path}`);
    });

    render(<Strategy path="/strategy/campaign/campaign-1" notify={vi.fn()} />);
    await screen.findByText("First: First description", { exact: true });
    expect(angleReads).toHaveLength(1);
    expect(hasListItemContaining("Selected angle 1 (Not loaded yet)")).toBe(
      true,
    );
    expect(hasListItemContaining("Selected angle 3 (Not loaded yet)")).toBe(
      true,
    );

    fireEvent.click(
      screen.getByRole("button", { name: "Load more angle details" }),
    );
    await screen.findByText("Second: Second description", { exact: true });
    expect(angleReads).toHaveLength(2);
    const angleSummary = screen.getAllByText("Angles", { exact: true })[0]
      ?.nextElementSibling;
    expect(
      Array.from(angleSummary?.querySelectorAll("li") ?? []).map((item) =>
        item.textContent?.replace("Remove from this draft", ""),
      ),
    ).toEqual([
      "Second: Second description",
      "First: First description",
      "Selected angle 3 (Unavailable)",
    ]);
    expect(angleSummary?.textContent).toContain("Second: Second description");
    expect(angleSummary?.textContent).toContain("First: First description");
    expect(angleSummary?.textContent).toContain(
      "Selected angle 3 (Unavailable)",
    );
    expect(angleSummary?.textContent).not.toContain("Not set");
    expect(angleSummary?.textContent).not.toContain("unavailable-legacy");
    expect(
      screen.queryByRole("button", { name: "Load more angle details" }),
    ).toBeNull();
  });

  it("keeps loaded preview details and retries a failed summary page with the same cursor", async () => {
    const angleReads: URL[] = [];
    let pageTwoCalls = 0;
    planningFetch.mockImplementation((path: string, init?: RequestInit) => {
      if (path === campaignPath)
        return Promise.resolve(
          campaign({ currentStep: 5, angleIds: ["first", "older"] }),
        );
      if (path === "/api/planning/audiences")
        return Promise.resolve({ items: [audienceA] });
      if (path === "/api/planning/objective")
        return Promise.resolve({ text: "Goal", version: 1 });
      if (path.startsWith("/api/planning/angles?") && !init?.method) {
        const url = readPath(path);
        angleReads.push(url);
        if (!url.searchParams.has("cursor"))
          return Promise.resolve({
            items: [angle("first", "First")],
            nextCursor: "retry+/cursor",
          });
        pageTwoCalls += 1;
        if (pageTwoCalls === 1)
          return Promise.reject(new Error("Page unavailable."));
        return Promise.resolve({
          items: [angle("older", "Older")],
          nextCursor: null,
        });
      }
      throw new Error(`Unexpected Planning request: ${path}`);
    });

    render(<Strategy path="/strategy/campaign/campaign-1" notify={vi.fn()} />);
    await screen.findByText("First: First description", { exact: true });
    fireEvent.click(
      screen.getByRole("button", { name: "Load more angle details" }),
    );
    expect((await screen.findByRole("alert")).textContent).toContain(
      "Page unavailable.",
    );
    expect(
      screen.getByText("First: First description", { exact: true }),
    ).toBeTruthy();
    expect(hasListItemContaining("Selected angle 2 (Details need retry)")).toBe(
      true,
    );

    fireEvent.click(
      screen.getByRole("button", { name: "Retry angle details" }),
    );
    await screen.findByText("Older: Older description", { exact: true });
    expect(angleReads).toHaveLength(3);
    expect(angleReads[1]?.searchParams.get("cursor")).toBe("retry+/cursor");
    expect(angleReads[2]?.searchParams.get("cursor")).toBe("retry+/cursor");
  });

  it("does not substitute live angle text when a review campaign has no brief snapshot", async () => {
    const angleReads: URL[] = [];
    planningFetch.mockImplementation((path: string, init?: RequestInit) => {
      if (path === campaignPath)
        return Promise.resolve(
          campaign({
            state: "review",
            currentStep: 5,
            angleIds: ["older", "first"],
          }),
        );
      if (path === "/api/planning/audiences")
        return Promise.resolve({ items: [audienceA] });
      if (path === "/api/planning/objective")
        return Promise.resolve({ text: "Goal", version: 1 });
      if (path.startsWith("/api/planning/angles?") && !init?.method) {
        const url = readPath(path);
        angleReads.push(url);
        if (angleReads.length === 1)
          return Promise.resolve({
            items: [angle("first", "First")],
            nextCursor: "older-cursor",
          });
        return Promise.resolve({
          items: [angle("older", "Older")],
          nextCursor: null,
        });
      }
      throw new Error(`Unexpected Planning request: ${path}`);
    });

    render(<Strategy path="/strategy/campaign/campaign-1" notify={vi.fn()} />);
    await screen.findByText("Brief submitted for review");
    expect(
      await screen.findByText(/does not reference a saved brief revision/i),
    ).toBeTruthy();
    expect(angleReads).toHaveLength(1);
    expect(screen.queryByText("First", { exact: true })).toBeNull();
    expect(
      screen.queryByRole("button", { name: "Load more angle details" }),
    ).toBeNull();
  });

  it("keeps selected IDs outside the loaded page in ordered save payloads", async () => {
    const selectedIds = ["older-1", "first", "older-2", "older-3", "older-4"];
    let patchBody: Record<string, unknown> | undefined;
    planningFetch.mockImplementation((path: string, init?: RequestInit) => {
      if (path === campaignPath && init?.method === "PATCH") {
        patchBody = JSON.parse(String(init.body)) as Record<string, unknown>;
        return Promise.resolve(
          campaign({ ...patchBody, version: 2, currentStep: 2 }),
        );
      }
      if (path === campaignPath && !init?.method)
        return Promise.resolve(campaign({ angleIds: selectedIds }));
      if (path === "/api/planning/audiences")
        return Promise.resolve({ items: [audienceA] });
      if (path === "/api/planning/objective")
        return Promise.resolve({ text: "Goal", version: 1 });
      if (path.startsWith("/api/planning/angles?") && !init?.method)
        return Promise.resolve({
          items: [angle("first", "First")],
          nextCursor: "older-page",
        });
      throw new Error(`Unexpected Planning request: ${path}`);
    });

    render(<Strategy path="/strategy/campaign/campaign-1" notify={vi.fn()} />);
    await screen.findByText("First description", { exact: true });
    fireEvent.click(screen.getByRole("button", { name: "Save and continue" }));
    await waitFor(() => expect(patchBody).toBeDefined());
    expect(patchBody?.angleIds).toEqual(selectedIds);
  });

  it("appends pages once, preserves server order, advances duplicate-only cursors, and removes the control at the end", async () => {
    const secondPage = deferred<{
      items: ReturnType<typeof angle>[];
      nextCursor: string | null;
    }>();
    const angleReads: URL[] = [];
    const firstAngle = angle("angle-a", "Angle A");
    const secondAngle = angle("angle-b", "Angle B");
    const first = [firstAngle, secondAngle];
    planningFetch.mockImplementation((path: string, init?: RequestInit) => {
      if (path === campaignPath) return Promise.resolve(campaign());
      if (path === "/api/planning/audiences")
        return Promise.resolve({ items: [audienceA] });
      if (path === "/api/planning/objective")
        return Promise.resolve({ text: "Goal", version: 1 });
      if (path.startsWith("/api/planning/angles?") && !init?.method) {
        const url = readPath(path);
        angleReads.push(url);
        if (angleReads.length === 1)
          return Promise.resolve({ items: first, nextCursor: "opaque+/=one" });
        if (angleReads.length === 2) return secondPage.promise;
        if (url.searchParams.get("cursor") === "opaque+/=two")
          return Promise.resolve({
            items: [firstAngle, secondAngle],
            nextCursor: "opaque/three",
          });
        if (url.searchParams.get("cursor") === "opaque/three")
          return Promise.resolve({
            items: [angle("angle-d", "Angle D")],
            nextCursor: null,
          });
      }
      throw new Error(`Unexpected Planning request: ${path}`);
    });

    render(<Strategy path="/strategy/campaign/campaign-1" notify={vi.fn()} />);
    await screen.findByText("Angle A description", { exact: true });
    expect(
      screen.getByText("Angle B description", { exact: true }),
    ).toBeTruthy();
    expect(angleReads[0]?.searchParams.get("audienceId")).toBe(audienceA.id);
    expect(angleReads[0]?.searchParams.has("cursor")).toBe(false);

    const loadMore = screen.getByRole("button", { name: "Load more angles" });
    fireEvent.click(loadMore);
    fireEvent.click(loadMore);
    await waitFor(() => expect(angleReads).toHaveLength(2));
    expect(loadMore).toHaveProperty("disabled", true);
    expect(angleReads[1]?.searchParams.get("cursor")).toBe("opaque+/=one");
    await act(async () => {
      secondPage.resolve({
        items: [secondAngle, angle("angle-c", "Angle C")],
        nextCursor: "opaque+/=two",
      });
      await secondPage.promise;
    });
    expect(
      screen.getAllByText("Angle B description", { exact: true }),
    ).toHaveLength(1);
    expect(
      screen.getByText("Angle C description", { exact: true }),
    ).toBeTruthy();

    fireEvent.click(screen.getByRole("button", { name: "Load more angles" }));
    await waitFor(() => expect(angleReads).toHaveLength(3));
    await waitFor(() =>
      expect(
        screen
          .getByRole("button", { name: "Load more angles" })
          .getAttribute("disabled"),
      ).toBeNull(),
    );
    expect(angleReads[2]?.searchParams.get("cursor")).toBe("opaque+/=two");
    expect(
      screen.getAllByText("Angle A description", { exact: true }),
    ).toHaveLength(1);

    fireEvent.click(screen.getByRole("button", { name: "Load more angles" }));
    await waitFor(() => expect(angleReads).toHaveLength(4));
    expect(angleReads[3]?.searchParams.get("cursor")).toBe("opaque/three");
    expect(
      await screen.findByText("Angle D description", { exact: true }),
    ).toBeTruthy();
    expect(
      screen.queryByRole("button", { name: "Load more angles" }),
    ).toBeNull();
  });

  it("retries a failed page with the same cursor and preserves loaded rows", async () => {
    const angleReads: URL[] = [];
    let pageTwoCalls = 0;
    planningFetch.mockImplementation((path: string, init?: RequestInit) => {
      if (path === campaignPath) return Promise.resolve(campaign());
      if (path === "/api/planning/audiences")
        return Promise.resolve({ items: [audienceA] });
      if (path === "/api/planning/objective")
        return Promise.resolve({ text: "Goal", version: 1 });
      if (path.startsWith("/api/planning/angles?") && !init?.method) {
        const url = readPath(path);
        angleReads.push(url);
        if (!url.searchParams.has("cursor"))
          return Promise.resolve({
            items: [angle("first", "First")],
            nextCursor: "retry + cursor",
          });
        pageTwoCalls += 1;
        if (pageTwoCalls === 1)
          return Promise.reject(new Error("Page unavailable."));
        return Promise.resolve({
          items: [angle("second", "Second")],
          nextCursor: null,
        });
      }
      throw new Error(`Unexpected Planning request: ${path}`);
    });

    render(<Strategy path="/strategy/campaign/campaign-1" notify={vi.fn()} />);
    await screen.findByText("First description", { exact: true });
    fireEvent.click(screen.getByRole("button", { name: "Load more angles" }));
    expect((await screen.findByRole("alert")).textContent).toContain(
      "Page unavailable.",
    );
    expect(screen.getByText("First description", { exact: true })).toBeTruthy();
    fireEvent.click(screen.getByRole("button", { name: "Load more angles" }));
    expect(
      await screen.findByText("Second description", { exact: true }),
    ).toBeTruthy();
    expect(angleReads[1]?.searchParams.get("cursor")).toBe("retry + cursor");
    expect(angleReads[2]?.searchParams.get("cursor")).toBe("retry + cursor");
    expect(
      screen.queryByRole("button", { name: "Load more angles" }),
    ).toBeNull();
  });

  it("ignores a delayed page after the audience changes and keeps the new audience rows", async () => {
    const stalePage = deferred<{
      items: ReturnType<typeof angle>[];
      nextCursor: string | null;
    }>();
    const currentPage = deferred<{
      items: ReturnType<typeof angle>[];
      nextCursor: string | null;
    }>();
    const angleReads: URL[] = [];
    planningFetch.mockImplementation((path: string, init?: RequestInit) => {
      if (path === campaignPath)
        return Promise.resolve(campaign({ angleIds: ["selected-old"] }));
      if (path === "/api/planning/audiences")
        return Promise.resolve({ items: [audienceA, audienceB] });
      if (path === "/api/planning/objective")
        return Promise.resolve({ text: "Goal", version: 1 });
      if (path.startsWith("/api/planning/angles?") && !init?.method) {
        const url = readPath(path);
        angleReads.push(url);
        if (
          url.searchParams.get("audienceId") === audienceA.id &&
          url.searchParams.get("cursor") === "old-cursor"
        )
          return stalePage.promise;
        if (url.searchParams.get("audienceId") === audienceA.id)
          return Promise.resolve({
            items: [angle("old-first", "Old first")],
            nextCursor: "old-cursor",
          });
        return currentPage.promise;
      }
      throw new Error(`Unexpected Planning request: ${path}`);
    });

    render(<Strategy path="/strategy/campaign/campaign-1" notify={vi.fn()} />);
    await screen.findByText("Old first description", { exact: true });
    fireEvent.click(screen.getByRole("button", { name: "Load more angles" }));
    await waitFor(() => expect(angleReads).toHaveLength(2));
    fireEvent.change(screen.getByRole("combobox", { name: "Audience" }), {
      target: { value: audienceB.id },
    });
    expect((await screen.findByRole("status")).textContent).toContain(
      "Loading angles…",
    );
    await act(async () => {
      stalePage.reject(new Error("Old audience page failed."));
      await Promise.resolve();
    });
    expect(
      screen.queryByText("Old audience page failed.", { exact: true }),
    ).toBeNull();
    expect(screen.getByRole("status").textContent).toContain("Loading angles…");
    await act(async () => {
      currentPage.resolve({
        items: [angle("new-first", "New first")],
        nextCursor: null,
      });
      await currentPage.promise;
    });
    expect(
      screen.getByText("New first description", { exact: true }),
    ).toBeTruthy();
    expect(screen.queryByRole("alert")).toBeNull();
    expect(
      screen.queryByRole("button", { name: "Load more angles" }),
    ).toBeNull();
  });

  it("ignores a delayed page from the previous workspace generation", async () => {
    const stalePage = deferred<{
      items: ReturnType<typeof angle>[];
      nextCursor: string | null;
    }>();
    let angleReads = 0;
    planningFetch.mockImplementation((path: string, init?: RequestInit) => {
      if (path === campaignPath)
        return Promise.resolve(
          campaign({
            currentStep: 5,
            angleIds: ["stale-workspace"],
          }),
        );
      if (path === "/api/planning/audiences")
        return Promise.resolve({ items: [audienceA] });
      if (path === "/api/planning/objective")
        return Promise.resolve({ text: "Goal", version: 1 });
      if (path.startsWith("/api/planning/angles?") && !init?.method) {
        const url = readPath(path);
        if (!url.searchParams.has("cursor"))
          return Promise.resolve({
            items: [angle(`first-${angleReads}`, `First ${angleReads++}`)],
            nextCursor: "workspace-cursor",
          });
        return stalePage.promise;
      }
      throw new Error(`Unexpected Planning request: ${path}`);
    });

    const view = render(
      <Strategy path="/strategy/campaign/campaign-1" notify={vi.fn()} />,
    );
    await screen.findByRole("button", { name: "Load more angle details" });
    fireEvent.click(
      screen.getByRole("button", { name: "Load more angle details" }),
    );
    setWorkspaceId("workspace-2");
    setGeneration(2);
    view.rerender(
      <Strategy path="/strategy/campaign/campaign-1" notify={vi.fn()} />,
    );
    await waitFor(() => expect(angleReads).toBe(2));
    await act(async () => {
      stalePage.resolve({
        items: [angle("stale-workspace", "Stale workspace")],
        nextCursor: null,
      });
      await stalePage.promise;
    });
    expect(
      screen.queryByText("Stale workspace: Stale workspace description", {
        exact: true,
      }),
    ).toBeNull();
    expect(hasListItemContaining("Selected angle 1 (Not loaded yet)")).toBe(
      true,
    );
    expect(hasListItemContaining("Selected angle 1 (Not loaded yet)")).toBe(
      true,
    );
  });

  it("invalidates a pending angle read on unmount", async () => {
    const pendingPage = deferred<{
      items: ReturnType<typeof angle>[];
      nextCursor: string | null;
    }>();
    planningFetch.mockImplementation((path: string, init?: RequestInit) => {
      if (path === campaignPath) return Promise.resolve(campaign());
      if (path === "/api/planning/audiences")
        return Promise.resolve({ items: [audienceA] });
      if (path === "/api/planning/objective")
        return Promise.resolve({ text: "Goal", version: 1 });
      if (path.startsWith("/api/planning/angles?") && !init?.method)
        return pendingPage.promise;
      throw new Error(`Unexpected Planning request: ${path}`);
    });

    const consoleError = vi
      .spyOn(console, "error")
      .mockImplementation(() => {});
    const view = render(
      <Strategy path="/strategy/campaign/campaign-1" notify={vi.fn()} />,
    );
    await waitFor(() =>
      expect(
        planningFetch.mock.calls.some(
          ([path, init]) =>
            path.startsWith("/api/planning/angles?") && !init?.method,
        ),
      ).toBe(true),
    );
    view.unmount();
    await act(async () => {
      pendingPage.reject(new Error("Unmounted page failed."));
      await Promise.resolve();
    });
    expect(consoleError).not.toHaveBeenCalled();
    consoleError.mockRestore();
  });

  it("does not apply a create response after its audience scope leaves and returns", async () => {
    const createResponse = deferred<{ id: string }>();
    const angleReads: URL[] = [];
    planningFetch.mockImplementation((path: string, init?: RequestInit) => {
      if (path === campaignPath) return Promise.resolve(campaign());
      if (path === "/api/planning/audiences")
        return Promise.resolve({ items: [audienceA, audienceB] });
      if (path === "/api/planning/objective")
        return Promise.resolve({ text: "Goal", version: 1 });
      if (path === "/api/planning/angles" && init?.method === "POST")
        return createResponse.promise;
      if (path.startsWith("/api/planning/angles?") && !init?.method) {
        const url = readPath(path);
        angleReads.push(url);
        const audience = url.searchParams.get("audienceId");
        return Promise.resolve({
          items: [
            angle(
              `first-${audience}`,
              audience === audienceA.id ? "Current A" : "Current B",
            ),
          ],
          nextCursor: null,
        });
      }
      throw new Error(`Unexpected Planning request: ${path}`);
    });

    render(<Strategy path="/strategy/campaign/campaign-1" notify={vi.fn()} />);
    await screen.findByText("Current A description", { exact: true });
    fireEvent.change(screen.getByRole("textbox", { name: "Angle name" }), {
      target: { value: "Late angle" },
    });
    fireEvent.click(screen.getByRole("button", { name: "Add angle" }));
    await waitFor(() =>
      expect(
        planningFetch.mock.calls.some(
          ([path, init]) =>
            path === "/api/planning/angles" && init?.method === "POST",
        ),
      ).toBe(true),
    );

    const audienceSelect = screen.getByRole("combobox", { name: "Audience" });
    fireEvent.change(audienceSelect, { target: { value: audienceB.id } });
    await screen.findByText("Current B description", { exact: true });
    fireEvent.change(screen.getByRole("combobox", { name: "Audience" }), {
      target: { value: audienceA.id },
    });
    await screen.findByText("Current A description", { exact: true });

    await act(async () => {
      createResponse.resolve({ id: "late-created-angle" });
      await createResponse.promise;
    });
    expect(angleReads).toHaveLength(3);
    expect(screen.queryByRole("checkbox", { name: /Late angle/ })).toBeNull();
    expect(screen.queryByRole("alert")).toBeNull();
  });

  it("merges a post-create first page without losing older rows or selected ID order", async () => {
    const fresh = angle("angle-new", "Angle new");
    const angleA = angle("angle-a", "Angle A");
    const angleB = angle("angle-b", "Angle B");
    const angleC = angle("angle-c", "Angle C");
    const angleD = angle("angle-d", "Angle D");
    const angleE = angle("angle-e", "Angle E");
    const angleF = angle("angle-f", "Angle F");
    const selectedIds = [angleC.id, angleA.id, angleB.id, angleD.id, angleE.id];
    const angleReads: URL[] = [];
    let firstPageCalls = 0;
    let patchBody: Record<string, unknown> | undefined;
    planningFetch.mockImplementation((path: string, init?: RequestInit) => {
      if (path === campaignPath && init?.method === "PATCH") {
        patchBody = JSON.parse(String(init.body)) as Record<string, unknown>;
        return Promise.resolve(
          campaign({ ...patchBody, version: 2, currentStep: 2 }),
        );
      }
      if (path === campaignPath && !init?.method)
        return Promise.resolve(campaign({ angleIds: selectedIds }));
      if (path === "/api/planning/audiences")
        return Promise.resolve({ items: [audienceA] });
      if (path === "/api/planning/objective")
        return Promise.resolve({ text: "Goal", version: 1 });
      if (path === "/api/planning/angles" && init?.method === "POST")
        return Promise.resolve({ id: fresh.id });
      if (path.startsWith("/api/planning/angles?") && !init?.method) {
        const url = readPath(path);
        angleReads.push(url);
        const cursor = url.searchParams.get("cursor");
        if (!cursor) {
          firstPageCalls += 1;
          if (firstPageCalls === 1)
            return Promise.resolve({
              items: [angleA, angleB],
              nextCursor: "after-first",
            });
          if (firstPageCalls === 2)
            return Promise.reject(new Error("Fresh angle page unavailable."));
          return Promise.resolve({
            items: [fresh, angleA, angleB],
            nextCursor: "after-create",
          });
        }
        if (cursor === "after-first")
          return Promise.resolve({
            items: [angleB, angleC, angleD, angleE],
            nextCursor: "before-create",
          });
        if (cursor === "after-create")
          return Promise.resolve({
            items: [angleA, angleB, angleC, angleD, angleE],
            nextCursor: "after-overlap",
          });
        if (cursor === "after-overlap")
          return Promise.resolve({ items: [angleF], nextCursor: null });
      }
      throw new Error(`Unexpected Planning request: ${path}`);
    });

    render(<Strategy path="/strategy/campaign/campaign-1" notify={vi.fn()} />);
    await screen.findByText("Angle A description", { exact: true });
    fireEvent.click(screen.getByRole("button", { name: "Load more angles" }));
    await screen.findByText("Angle C description", { exact: true });
    expect(screen.getByRole("checkbox", { name: /Angle C/ })).toHaveProperty(
      "checked",
      true,
    );
    expect(screen.getByRole("checkbox", { name: /Angle D/ })).toHaveProperty(
      "checked",
      true,
    );

    fireEvent.change(screen.getByRole("textbox", { name: "Angle name" }), {
      target: { value: fresh.name },
    });
    fireEvent.change(screen.getByRole("textbox", { name: "What it says" }), {
      target: { value: fresh.description },
    });
    fireEvent.click(screen.getByRole("button", { name: "Add angle" }));
    expect((await screen.findByRole("alert")).textContent).toContain(
      "Fresh angle page unavailable.",
    );
    expect(
      screen.getByText("Angle C description", { exact: true }),
    ).toBeTruthy();
    expect(
      screen.getByRole("button", { name: "Retry angle refresh" }),
    ).toBeTruthy();
    fireEvent.click(
      screen.getByRole("button", { name: "Retry angle refresh" }),
    );
    await screen.findByText("Angle new description", { exact: true });
    expect(screen.getByRole("checkbox", { name: /Angle new/ })).toHaveProperty(
      "checked",
      true,
    );

    fireEvent.click(screen.getByRole("button", { name: "Load more angles" }));
    await waitFor(() => expect(angleReads).toHaveLength(5));
    expect(angleReads[3]?.searchParams.has("cursor")).toBe(false);
    expect(angleReads[4]?.searchParams.get("cursor")).toBe("after-create");
    expect(
      screen.getAllByText("Angle C description", { exact: true }),
    ).toHaveLength(1);
    fireEvent.click(screen.getByRole("button", { name: "Load more angles" }));
    await screen.findByText("Angle F description", { exact: true });
    expect(angleReads[5]?.searchParams.get("cursor")).toBe("after-overlap");
    expect(
      screen.queryByRole("button", { name: "Load more angles" }),
    ).toBeNull();

    fireEvent.click(screen.getByRole("button", { name: "Save and continue" }));
    await waitFor(() => expect(patchBody).toBeDefined());
    expect(patchBody?.angleIds).toEqual([...selectedIds, fresh.id]);
  });

  it("keeps angle edit text on errors, reuses the retry key, and changes keys for changed payloads", async () => {
    const original = angle("edit-angle", "Original");
    const updated = {
      ...original,
      name: "Revised name",
      description: "Revised description",
      version: 2,
    };
    const editCalls: RequestInit[] = [];
    const campaignWrites: RequestInit[] = [];
    let updateAttempt = 0;
    let currentAngle = original;
    planningFetch.mockImplementation((path: string, init?: RequestInit) => {
      if (path === campaignPath && init?.method === "PATCH") {
        campaignWrites.push(init);
        return Promise.resolve(
          campaign({ ...JSON.parse(String(init.body)), version: 2 }),
        );
      }
      if (path === campaignPath)
        return Promise.resolve(campaign({ angleIds: [original.id] }));
      if (path === "/api/planning/audiences")
        return Promise.resolve({ items: [audienceA] });
      if (path === "/api/planning/objective")
        return Promise.resolve({ text: "Goal", version: 1 });
      if (path.startsWith("/api/planning/angles?") && !init?.method)
        return Promise.resolve({ items: [currentAngle], nextCursor: "older" });
      if (
        path === `/api/planning/angles/${original.id}` &&
        init?.method === "PATCH"
      ) {
        editCalls.push(init);
        updateAttempt += 1;
        if (updateAttempt < 3)
          return Promise.reject(new Error("Angle write outcome unknown."));
        currentAngle = updated;
        return Promise.resolve(updated);
      }
      throw new Error(`Unexpected Planning request: ${path}`);
    });

    render(<Strategy path="/strategy/campaign/campaign-1" notify={vi.fn()} />);
    await screen.findByText("Original description", { exact: true });
    fireEvent.click(screen.getByRole("button", { name: "Edit angle" }));
    const editForm = screen.getByRole("form", { name: "Edit angle Original" });
    expect(
      within(editForm).getByRole("textbox", { name: "Angle name" }),
    ).toHaveProperty("value", "Original");
    fireEvent.change(
      within(editForm).getByRole("textbox", { name: "Angle name" }),
      {
        target: { value: "Revised name" },
      },
    );
    fireEvent.change(
      within(editForm).getByRole("textbox", { name: "What it says" }),
      {
        target: { value: "Revised description" },
      },
    );
    fireEvent.click(screen.getByRole("button", { name: "Save angle" }));
    expect((await screen.findByRole("alert")).textContent).toContain(
      "Angle write outcome unknown.",
    );
    expect(
      within(
        screen.getByRole("form", { name: "Edit angle Original" }),
      ).getByRole("textbox", { name: "What it says" }),
    ).toHaveProperty("value", "Revised description");

    fireEvent.click(screen.getByRole("button", { name: "Save angle" }));
    await waitFor(() => expect(editCalls).toHaveLength(2));
    const firstRetryHeaders = editCalls[0]?.headers as
      | Record<string, string>
      | undefined;
    const secondRetryHeaders = editCalls[1]?.headers as
      | Record<string, string>
      | undefined;
    expect(editCalls[1]?.headers).toMatchObject({
      "Idempotency-Key": firstRetryHeaders?.["Idempotency-Key"],
    });
    expect(editCalls[0]?.body).toBe(editCalls[1]?.body);

    fireEvent.change(
      within(
        screen.getByRole("form", { name: "Edit angle Original" }),
      ).getByRole("textbox", { name: "What it says" }),
      { target: { value: "A deliberate new payload" } },
    );
    fireEvent.click(screen.getByRole("button", { name: "Save angle" }));
    await screen.findByText("Revised description", { exact: true });
    expect(editCalls).toHaveLength(3);
    const changedPayloadHeaders = editCalls[2]?.headers as
      | Record<string, string>
      | undefined;
    expect(changedPayloadHeaders?.["Idempotency-Key"]).not.toBe(
      secondRetryHeaders?.["Idempotency-Key"],
    );
    expect(JSON.parse(String(editCalls[0]?.body))).toMatchObject({
      expectedVersion: 1,
      name: "Revised name",
      description: "Revised description",
    });
    expect(campaignWrites).toHaveLength(0);
  });

  it("requires archive confirmation and explicit incomplete-draft save after removing an unavailable selection", async () => {
    const active = angle("active-angle", "Active reusable angle");
    const archiveCalls: RequestInit[] = [];
    const campaignWrites: RequestInit[] = [];
    let savedAngleIds: string[] | undefined;
    let archived = false;
    planningFetch.mockImplementation((path: string, init?: RequestInit) => {
      if (path === campaignPath && init?.method === "PATCH") {
        campaignWrites.push(init);
        const body = JSON.parse(String(init.body)) as { angleIds: string[] };
        savedAngleIds = body.angleIds;
        return Promise.resolve(
          campaign({ angleIds: body.angleIds, version: 2 }),
        );
      }
      if (path === campaignPath)
        return Promise.resolve(
          campaign({ angleIds: [active.id, "unavailable-angle"] }),
        );
      if (path === "/api/planning/audiences")
        return Promise.resolve({ items: [audienceA] });
      if (path === "/api/planning/objective")
        return Promise.resolve({ text: "Goal", version: 1 });
      if (path.startsWith("/api/planning/angles?") && !init?.method)
        return Promise.resolve({
          items: archived ? [] : [active],
          nextCursor: null,
        });
      if (
        path === `/api/planning/angles/${active.id}/archive` &&
        init?.method === "POST"
      ) {
        archiveCalls.push(init);
        archived = true;
        return Promise.resolve({ ...active, active: false, version: 2 });
      }
      throw new Error(`Unexpected Planning request: ${path}`);
    });

    render(<Strategy path="/strategy/campaign/campaign-1" notify={vi.fn()} />);
    await screen.findByText("Active reusable angle description", {
      exact: true,
    });
    expect(
      screen.getAllByRole("button", { name: "Remove from this draft" }),
    ).toHaveLength(2);
    fireEvent.click(screen.getByRole("button", { name: "Archive angle" }));
    expect(screen.getByText("Archive reusable angle?")).toBeTruthy();
    expect(archiveCalls).toHaveLength(0);
    expect(campaignWrites).toHaveLength(0);

    fireEvent.click(screen.getByRole("button", { name: "Confirm archive" }));
    await waitFor(() => expect(archiveCalls).toHaveLength(1));
    await waitFor(() =>
      expect(
        screen.getAllByRole("button", { name: "Remove from this draft" }),
      ).toHaveLength(1),
    );
    expect(campaignWrites).toHaveLength(0);
    expect(screen.getByText(/Selected angle 1 \(Unavailable\)/)).toBeTruthy();
    fireEvent.click(
      screen.getByRole("button", { name: "Remove from this draft" }),
    );
    fireEvent.click(
      screen.getByRole("button", { name: "Save incomplete draft at Angles" }),
    );
    await waitFor(() => expect(campaignWrites).toHaveLength(1));
    expect(savedAngleIds).toEqual([]);
    expect(JSON.parse(String(campaignWrites[0]?.body))).toMatchObject({
      currentStep: 1,
      angleIds: [],
    });
  });

  it("renders the exact immutable brief snapshot and rejects a response for another campaign", async () => {
    const snapshot = {
      objective: { text: "Reviewed goal", version: 1 },
      audience: { id: audienceA.id, label: "Reviewed audience", version: 3 },
      angles: [
        {
          id: "snapshot-angle",
          name: "Reviewed angle",
          description: "Frozen angle copy",
          provenance: "manual" as const,
        },
      ],
      accounts: [],
      channel: "organic",
      format: "video",
      pace: "daily",
      spokenCaptions: true,
    };
    const briefReads: string[] = [];
    const firstBrief = deferred<Record<string, unknown>>();
    let briefResult: Record<string, unknown> = {
      id: "brief-revision-7",
      campaignId: "another-campaign",
      revision: 7,
      sourceCampaignVersion: 9,
      schemaVersion: 1,
      snapshot,
      createdAt: "2026-10-30T00:00:00Z",
    };
    planningFetch.mockImplementation((path: string, init?: RequestInit) => {
      if (path === campaignPath)
        return Promise.resolve(
          campaign({
            state: "review",
            currentStep: 5,
            reviewBriefId: "brief-revision-7",
            angleIds: ["live-angle"],
          }),
        );
      if (path === "/api/planning/audiences")
        return Promise.resolve({ items: [audienceA] });
      if (path === "/api/planning/objective")
        return Promise.resolve({ text: "Live goal", version: 2 });
      if (path.startsWith("/api/planning/angles?") && !init?.method)
        return Promise.resolve({
          items: [angle("live-angle", "Live angle")],
          nextCursor: "later",
        });
      if (path === "/api/planning/briefs/brief-revision-7") {
        briefReads.push(path);
        return briefReads.length === 1
          ? firstBrief.promise
          : Promise.resolve(briefResult);
      }
      throw new Error(`Unexpected Planning request: ${path}`);
    });

    const view = render(
      <Strategy path="/strategy/campaign/campaign-1" notify={vi.fn()} />,
    );
    await waitFor(() => expect(briefReads).toHaveLength(1));
    await screen.findByText("Loading immutable brief revision…", {
      exact: true,
    });
    await act(async () => firstBrief.resolve(briefResult));
    expect(
      await screen.findByText(
        "The saved brief does not match this campaign revision.",
        { exact: true },
      ),
    ).toBeTruthy();
    expect(briefReads).toEqual(["/api/planning/briefs/brief-revision-7"]);
    expect(screen.queryByText("Reviewed angle", { exact: true })).toBeNull();
    expect(screen.queryByRole("checkbox")).toBeNull();
    expect(
      screen.queryByRole("button", { name: "Load more angles" }),
    ).toBeNull();

    briefResult = {
      id: "brief-revision-7",
      campaignId: "campaign-1",
      revision: 7,
      sourceCampaignVersion: 9,
      schemaVersion: 1,
      snapshot,
      createdAt: "2026-10-30T00:00:00Z",
    };
    fireEvent.click(
      screen.getByRole("button", { name: "Retry brief snapshot" }),
    );
    expect(
      await screen.findByText("Frozen angle copy", { exact: true }),
    ).toBeTruthy();
    expect(screen.getByText("Reviewed goal", { exact: true })).toBeTruthy();
    expect(screen.queryByText("Live goal", { exact: true })).toBeNull();
    expect(screen.queryByText("Live angle", { exact: true })).toBeNull();
    expect(briefReads).toHaveLength(2);
    view.unmount();
  });

  it("keeps archived campaigns without a brief honest about missing snapshots", async () => {
    planningFetch.mockImplementation((path: string, init?: RequestInit) => {
      if (path === campaignPath)
        return Promise.resolve(
          campaign({ state: "archived", reviewBriefId: null }),
        );
      if (path === "/api/planning/audiences")
        return Promise.resolve({ items: [audienceA] });
      if (path === "/api/planning/objective")
        return Promise.resolve({ text: "Goal", version: 1 });
      if (path.startsWith("/api/planning/angles?") && !init?.method)
        return Promise.resolve({ items: [], nextCursor: null });
      throw new Error(`Unexpected Planning request: ${path}`);
    });

    render(<Strategy path="/strategy/campaign/campaign-1" notify={vi.fn()} />);
    expect(
      await screen.findByText(/archived before a brief revision was saved/i),
    ).toBeTruthy();
    expect(planningFetch).not.toHaveBeenCalledWith(
      "/api/planning/briefs/undefined",
    );
  });

  it("ignores an angle edit response that arrives after the workspace generation changes", async () => {
    const original = angle("late-edit", "Current angle");
    const mutation = deferred<typeof original>();
    const notify = vi.fn();
    let writes = 0;
    planningFetch.mockImplementation((path: string, init?: RequestInit) => {
      if (path === campaignPath)
        return Promise.resolve(campaign({ angleIds: [original.id] }));
      if (path === "/api/planning/audiences")
        return Promise.resolve({ items: [audienceA] });
      if (path === "/api/planning/objective")
        return Promise.resolve({ text: "Goal", version: 1 });
      if (path.startsWith("/api/planning/angles?") && !init?.method)
        return Promise.resolve({ items: [original], nextCursor: null });
      if (
        path === `/api/planning/angles/${original.id}` &&
        init?.method === "PATCH"
      ) {
        writes += 1;
        return mutation.promise;
      }
      throw new Error(`Unexpected Planning request: ${path}`);
    });

    const view = render(
      <Strategy path="/strategy/campaign/campaign-1" notify={notify} />,
    );
    await screen.findByText("Current angle description", { exact: true });
    fireEvent.click(screen.getByRole("button", { name: "Edit angle" }));
    fireEvent.change(
      within(
        screen.getByRole("form", { name: "Edit angle Current angle" }),
      ).getByRole("textbox", { name: "Angle name" }),
      {
        target: { value: "Stale workspace edit" },
      },
    );
    fireEvent.click(screen.getByRole("button", { name: "Save angle" }));
    await waitFor(() => expect(writes).toBe(1));

    setGeneration(2);
    view.rerender(
      <Strategy path="/strategy/campaign/campaign-1" notify={notify} />,
    );
    await screen.findByText("Current angle description", { exact: true });
    await act(async () => {
      mutation.resolve({
        ...original,
        name: "Stale workspace edit",
        description: "Stale response text",
        version: 2,
      });
      await mutation.promise;
    });

    expect(
      screen.queryByText("Stale response text", { exact: true }),
    ).toBeNull();
    expect(notify).not.toHaveBeenCalledWith("Reusable angle updated.");
  });

  it("uses immutable snapshot angles on approved campaigns after live angle changes", async () => {
    const snapshot = {
      objective: { text: "Approved goal", version: 1 },
      audience: { id: audienceA.id, label: "Approved audience", version: 1 },
      angles: [
        {
          id: "historical-angle",
          name: "Approved angle name",
          description: "Approved angle description",
          provenance: "provider" as const,
        },
      ],
      accounts: [],
      channel: "organic",
      format: "video",
      pace: "daily",
      spokenCaptions: false,
    };
    planningFetch.mockImplementation((path: string, init?: RequestInit) => {
      if (path === campaignPath)
        return Promise.resolve(
          campaign({
            state: "approved",
            currentStep: 5,
            reviewBriefId: "approved-brief",
            angleIds: ["historical-angle"],
          }),
        );
      if (path === "/api/planning/audiences")
        return Promise.resolve({ items: [audienceA] });
      if (path === "/api/planning/objective")
        return Promise.resolve({ text: "Changed live goal", version: 2 });
      if (path.startsWith("/api/planning/angles?") && !init?.method)
        return Promise.resolve({
          items: [angle("historical-angle", "Live archived angle")],
          nextCursor: null,
        });
      if (path === "/api/planning/briefs/approved-brief")
        return Promise.resolve({
          id: "approved-brief",
          campaignId: "campaign-1",
          revision: 3,
          sourceCampaignVersion: 7,
          schemaVersion: 1,
          snapshot,
          createdAt: "2026-10-30T00:00:00Z",
        });
      throw new Error(`Unexpected Planning request: ${path}`);
    });

    render(<Strategy path="/strategy/campaign/campaign-1" notify={vi.fn()} />);
    expect(
      await screen.findByText("Approved angle description", { exact: true }),
    ).toBeTruthy();
    expect(screen.getByText("Approved goal", { exact: true })).toBeTruthy();
    expect(
      screen.queryByText("Live archived angle", { exact: true }),
    ).toBeNull();
    expect(screen.queryByText("Changed live goal", { exact: true })).toBeNull();
    expect(screen.queryByRole("button", { name: "Edit angle" })).toBeNull();
    expect(
      screen.queryByRole("button", { name: "Load more angles" }),
    ).toBeNull();
  });

  it("requires refresh after an archive conflict, including after cancel and reopen", async () => {
    const original = angle("archive-conflict", "Archive conflict angle");
    const refreshed = {
      ...original,
      version: 4,
      description: "Refreshed archive copy",
    };
    const archiveCalls: RequestInit[] = [];
    let archiveAttempt = 0;
    let archived = false;
    let angleReads = 0;
    planningFetch.mockImplementation((path: string, init?: RequestInit) => {
      if (path === campaignPath)
        return Promise.resolve(campaign({ angleIds: [original.id] }));
      if (path === "/api/planning/audiences")
        return Promise.resolve({ items: [audienceA] });
      if (path === "/api/planning/objective")
        return Promise.resolve({ text: "Goal", version: 1 });
      if (path.startsWith("/api/planning/angles?") && !init?.method) {
        angleReads += 1;
        return Promise.resolve({
          items: archived ? [] : [angleReads === 1 ? original : refreshed],
          nextCursor: null,
        });
      }
      if (
        path === `/api/planning/angles/${original.id}/archive` &&
        init?.method === "POST"
      ) {
        archiveCalls.push(init);
        archiveAttempt += 1;
        if (archiveAttempt === 1)
          return Promise.reject(
            Object.assign(new Error("Angle version changed."), {
              status: 409,
            }),
          );
        archived = true;
        return Promise.resolve({ ...refreshed, active: false, version: 5 });
      }
      throw new Error(`Unexpected Planning request: ${path}`);
    });

    render(<Strategy path="/strategy/campaign/campaign-1" notify={vi.fn()} />);
    await screen.findByText("Archive conflict angle description", {
      exact: true,
    });
    fireEvent.click(screen.getByRole("button", { name: "Archive angle" }));
    fireEvent.click(screen.getByRole("button", { name: "Confirm archive" }));
    expect((await screen.findByRole("alert")).textContent).toContain(
      "Angle version changed.",
    );
    expect(archiveCalls).toHaveLength(1);

    fireEvent.click(screen.getByRole("button", { name: "Cancel archive" }));
    fireEvent.click(screen.getByRole("button", { name: "Archive angle" }));
    expect(
      screen.getByRole("button", { name: "Confirm archive" }),
    ).toHaveProperty("disabled", true);
    expect(archiveCalls).toHaveLength(1);
    fireEvent.click(
      screen.getByRole("button", { name: "Refresh angle version" }),
    );
    await screen.findByText("Refreshed archive copy", { exact: true });
    expect(
      screen.getByRole("button", { name: "Confirm archive" }),
    ).toHaveProperty("disabled", false);
    fireEvent.click(screen.getByRole("button", { name: "Confirm archive" }));
    await waitFor(() => expect(archiveCalls).toHaveLength(2));
    expect(JSON.parse(String(archiveCalls[0]?.body))).toEqual({
      expectedVersion: 1,
    });
    expect(JSON.parse(String(archiveCalls[1]?.body))).toEqual({
      expectedVersion: 4,
    });
    const firstArchiveHeaders = archiveCalls[0]?.headers as
      | Record<string, string>
      | undefined;
    const rebasedArchiveHeaders = archiveCalls[1]?.headers as
      | Record<string, string>
      | undefined;
    expect(rebasedArchiveHeaders?.["Idempotency-Key"]).not.toBe(
      firstArchiveHeaders?.["Idempotency-Key"],
    );
  });

  it("keeps a stale edit selected and blocks retry when a concurrent page shift hides it", async () => {
    const first = angle("page-first", "First page angle");
    const target = angle("page-older", "Older page angle");
    const angleReads: URL[] = [];
    const editCalls: RequestInit[] = [];
    let olderPageReads = 0;
    planningFetch.mockImplementation((path: string, init?: RequestInit) => {
      if (path === campaignPath)
        return Promise.resolve(campaign({ angleIds: [target.id] }));
      if (path === "/api/planning/audiences")
        return Promise.resolve({ items: [audienceA] });
      if (path === "/api/planning/objective")
        return Promise.resolve({ text: "Goal", version: 1 });
      if (path.startsWith("/api/planning/angles?") && !init?.method) {
        const url = readPath(path);
        angleReads.push(url);
        if (!url.searchParams.has("cursor"))
          return Promise.resolve({ items: [first], nextCursor: "older-page" });
        olderPageReads += 1;
        if (olderPageReads === 1)
          return Promise.resolve({ items: [target], nextCursor: "last-page" });
        return Promise.resolve({ items: [], nextCursor: "last-page" });
      }
      if (
        path === `/api/planning/angles/${target.id}` &&
        init?.method === "PATCH"
      ) {
        editCalls.push(init);
        return Promise.reject(
          Object.assign(new Error("Angle changed elsewhere."), {
            status: 409,
          }),
        );
      }
      throw new Error(`Unexpected Planning request: ${path}`);
    });

    render(<Strategy path="/strategy/campaign/campaign-1" notify={vi.fn()} />);
    await screen.findByText("First page angle description", { exact: true });
    fireEvent.click(screen.getByRole("button", { name: "Load more angles" }));
    await screen.findByText("Older page angle description", { exact: true });
    const olderEditButton = screen.getAllByRole("button", {
      name: "Edit angle",
    })[1];
    expect(olderEditButton).toBeDefined();
    if (!olderEditButton)
      throw new Error("Older angle edit action was not rendered.");
    fireEvent.click(olderEditButton);
    const editForm = screen.getByRole("form", {
      name: "Edit angle Older page angle",
    });
    fireEvent.change(
      within(editForm).getByRole("textbox", { name: "Angle name" }),
      { target: { value: "Typed edit must remain" } },
    );
    fireEvent.click(
      within(editForm).getByRole("button", { name: "Save angle" }),
    );
    expect((await screen.findByRole("alert")).textContent).toContain(
      "Angle changed elsewhere.",
    );

    fireEvent.click(
      screen.getByRole("button", { name: "Refresh angle version" }),
    );
    await screen.findByText(/does not confirm it was archived/i);
    expect(angleReads.at(-1)?.searchParams.get("cursor")).toBe("older-page");
    const stillEditing = screen.getByRole("form", {
      name: "Edit angle Older page angle",
    });
    expect(
      within(stillEditing).getByRole("textbox", { name: "Angle name" }),
    ).toHaveProperty("value", "Typed edit must remain");
    expect(
      screen.getByRole("checkbox", { name: /Older page angle/ }),
    ).toHaveProperty("checked", true);
    expect(
      screen.getByRole("button", { name: "Load more angles" }),
    ).toBeTruthy();

    fireEvent.click(
      within(stillEditing).getByRole("button", { name: "Save angle" }),
    );
    expect(editCalls).toHaveLength(1);
  });

  it("refreshes a loaded older-page row in place and preserves the next cursor", async () => {
    const first = angle("ordered-first", "First unchanged");
    const second = angle("ordered-second", "Second stale");
    const refreshed = {
      ...second,
      name: "Second refreshed",
      description: "New server description",
      version: 4,
    };
    const edited = {
      ...refreshed,
      name: "Second edited",
      description: "Edited description",
      version: 5,
    };
    const angleReads: URL[] = [];
    const editCalls: RequestInit[] = [];
    let secondPageReads = 0;
    planningFetch.mockImplementation((path: string, init?: RequestInit) => {
      if (path === campaignPath) return Promise.resolve(campaign());
      if (path === "/api/planning/audiences")
        return Promise.resolve({ items: [audienceA] });
      if (path === "/api/planning/objective")
        return Promise.resolve({ text: "Goal", version: 1 });
      if (path.startsWith("/api/planning/angles?") && !init?.method) {
        const url = readPath(path);
        angleReads.push(url);
        if (!url.searchParams.has("cursor"))
          return Promise.resolve({ items: [first], nextCursor: "second-page" });
        if (url.searchParams.get("cursor") === "second-page") {
          secondPageReads += 1;
          return Promise.resolve({
            items: [secondPageReads === 1 ? second : refreshed],
            nextCursor: "later-page",
          });
        }
        if (url.searchParams.get("cursor") === "later-page")
          return Promise.resolve({ items: [], nextCursor: null });
      }
      if (
        path === `/api/planning/angles/${second.id}` &&
        init?.method === "PATCH"
      ) {
        editCalls.push(init);
        if (editCalls.length === 1)
          return Promise.reject(
            Object.assign(new Error("Angle changed elsewhere."), {
              status: 409,
            }),
          );
        return Promise.resolve(edited);
      }
      throw new Error(`Unexpected Planning request: ${path}`);
    });

    render(<Strategy path="/strategy/campaign/campaign-1" notify={vi.fn()} />);
    await screen.findByText("First unchanged description", { exact: true });
    fireEvent.click(screen.getByRole("button", { name: "Load more angles" }));
    await screen.findByText("Second stale description", { exact: true });
    const secondEditButton = screen.getAllByRole("button", {
      name: "Edit angle",
    })[1];
    expect(secondEditButton).toBeDefined();
    if (!secondEditButton)
      throw new Error("Second angle edit action was not rendered.");
    fireEvent.click(secondEditButton);
    const editForm = screen.getByRole("form", {
      name: "Edit angle Second stale",
    });
    fireEvent.change(
      within(editForm).getByRole("textbox", { name: "Angle name" }),
      { target: { value: "Second edited" } },
    );
    fireEvent.click(
      within(editForm).getByRole("button", { name: "Save angle" }),
    );
    expect((await screen.findByRole("alert")).textContent).toContain(
      "Angle changed elsewhere.",
    );
    fireEvent.click(
      screen.getByRole("button", { name: "Refresh angle version" }),
    );
    await waitFor(() => expect(angleReads).toHaveLength(3));
    expect(angleReads[2]?.searchParams.get("cursor")).toBe("second-page");
    expect(
      await screen.findByText("New server description", { exact: true }),
    ).toBeTruthy();
    expect(screen.getByText("Second refreshed", { exact: true })).toBeTruthy();
    expect(
      within(
        screen.getByRole("form", { name: "Edit angle Second refreshed" }),
      ).getByRole("textbox", { name: "Angle name" }),
    ).toHaveProperty("value", "Second edited");

    fireEvent.click(
      within(
        screen.getByRole("form", { name: "Edit angle Second refreshed" }),
      ).getByRole("button", { name: "Save angle" }),
    );
    await screen.findByText("Edited description", { exact: true });
    expect(JSON.parse(String(editCalls[1]?.body))).toMatchObject({
      expectedVersion: 4,
      name: "Second edited",
    });
    expect(
      screen
        .getAllByRole("button", { name: "Edit angle" })
        .map(
          (button) =>
            button.closest(".info-row")?.querySelector("strong")?.textContent,
        ),
    ).toEqual(["First unchanged", "Second edited"]);
    fireEvent.click(screen.getByRole("button", { name: "Load more angles" }));
    await waitFor(() =>
      expect(angleReads.at(-1)?.searchParams.get("cursor")).toBe("later-page"),
    );
  });

  it("does not treat an omitted archive-conflict target on a partial page as archived", async () => {
    const target = angle("shifted-archive", "Shifted active angle");
    const angleReads: URL[] = [];
    const archiveCalls: RequestInit[] = [];
    let archivedReads = 0;
    planningFetch.mockImplementation((path: string, init?: RequestInit) => {
      if (path === campaignPath)
        return Promise.resolve(campaign({ angleIds: [target.id] }));
      if (path === "/api/planning/audiences")
        return Promise.resolve({ items: [audienceA] });
      if (path === "/api/planning/objective")
        return Promise.resolve({ text: "Goal", version: 1 });
      if (path.startsWith("/api/planning/angles?") && !init?.method) {
        const url = readPath(path);
        angleReads.push(url);
        archivedReads += 1;
        return archivedReads === 1
          ? Promise.resolve({ items: [target], nextCursor: "shifted-page" })
          : Promise.resolve({ items: [], nextCursor: "shifted-page" });
      }
      if (
        path === `/api/planning/angles/${target.id}/archive` &&
        init?.method === "POST"
      ) {
        archiveCalls.push(init);
        return Promise.reject(
          Object.assign(new Error("Angle version changed."), {
            status: 409,
          }),
        );
      }
      throw new Error(`Unexpected Planning request: ${path}`);
    });

    render(<Strategy path="/strategy/campaign/campaign-1" notify={vi.fn()} />);
    await screen.findByText("Shifted active angle description", {
      exact: true,
    });
    fireEvent.click(screen.getByRole("button", { name: "Archive angle" }));
    fireEvent.click(screen.getByRole("button", { name: "Confirm archive" }));
    expect((await screen.findByRole("alert")).textContent).toContain(
      "Angle version changed.",
    );
    fireEvent.click(
      screen.getByRole("button", { name: "Refresh angle version" }),
    );
    expect((await screen.findByRole("alert")).textContent).toContain(
      "does not confirm it was archived",
    );
    expect(angleReads).toHaveLength(2);
    expect(
      screen.getByRole("checkbox", { name: /Shifted active angle/ }),
    ).toHaveProperty("checked", true);
    expect(
      screen.getByRole("button", { name: "Confirm archive" }),
    ).toHaveProperty("disabled", true);
    expect(
      screen.getByRole("button", { name: "Load more angles" }),
    ).toBeTruthy();
    expect(archiveCalls).toHaveLength(1);
  });

  it("cancels angle editing without writing or changing the selected draft angle", async () => {
    const active = angle("cancel-edit", "Keep selected angle");
    const writes: RequestInit[] = [];
    planningFetch.mockImplementation((path: string, init?: RequestInit) => {
      if (path === campaignPath)
        return Promise.resolve(campaign({ angleIds: [active.id] }));
      if (path === "/api/planning/audiences")
        return Promise.resolve({ items: [audienceA] });
      if (path === "/api/planning/objective")
        return Promise.resolve({ text: "Goal", version: 1 });
      if (path.startsWith("/api/planning/angles?") && !init?.method)
        return Promise.resolve({ items: [active], nextCursor: null });
      if (
        path === `/api/planning/angles/${active.id}` &&
        init?.method === "PATCH"
      ) {
        writes.push(init);
        return Promise.resolve(active);
      }
      throw new Error(`Unexpected Planning request: ${path}`);
    });

    render(<Strategy path="/strategy/campaign/campaign-1" notify={vi.fn()} />);
    await screen.findByText("Keep selected angle description", { exact: true });
    expect(
      screen.getByRole("checkbox", { name: /Keep selected angle/ }),
    ).toHaveProperty("checked", true);
    fireEvent.click(screen.getByRole("button", { name: "Edit angle" }));
    fireEvent.change(
      within(
        screen.getByRole("form", { name: "Edit angle Keep selected angle" }),
      ).getByRole("textbox", { name: "Angle name" }),
      {
        target: { value: "Unsaved angle name" },
      },
    );
    fireEvent.click(screen.getByRole("button", { name: "Cancel edit" }));

    expect(writes).toHaveLength(0);
    expect(screen.queryByRole("form", { name: /Edit angle/ })).toBeNull();
    expect(
      screen.getByRole("checkbox", { name: /Keep selected angle/ }),
    ).toHaveProperty("checked", true);
    expect(
      screen.queryByText("Unsaved angle name", { exact: true }),
    ).toBeNull();
  });

  it("submits only one archive when confirmation is clicked twice while pending", async () => {
    const active = angle("double-archive", "Single archive angle");
    const archive = deferred<ReturnType<typeof angle>>();
    const archiveCalls: RequestInit[] = [];
    planningFetch.mockImplementation((path: string, init?: RequestInit) => {
      if (path === campaignPath)
        return Promise.resolve(campaign({ angleIds: [active.id] }));
      if (path === "/api/planning/audiences")
        return Promise.resolve({ items: [audienceA] });
      if (path === "/api/planning/objective")
        return Promise.resolve({ text: "Goal", version: 1 });
      if (path.startsWith("/api/planning/angles?") && !init?.method)
        return Promise.resolve({ items: [active], nextCursor: null });
      if (
        path === `/api/planning/angles/${active.id}/archive` &&
        init?.method === "POST"
      ) {
        archiveCalls.push(init);
        return archive.promise;
      }
      throw new Error(`Unexpected Planning request: ${path}`);
    });

    render(<Strategy path="/strategy/campaign/campaign-1" notify={vi.fn()} />);
    await screen.findByText("Single archive angle description", {
      exact: true,
    });
    fireEvent.click(screen.getByRole("button", { name: "Archive angle" }));
    const confirm = screen.getByRole("button", { name: "Confirm archive" });
    fireEvent.click(confirm);
    fireEvent.click(confirm);
    await waitFor(() => expect(archiveCalls).toHaveLength(1));
    expect(confirm).toHaveProperty("disabled", true);

    await act(async () => {
      archive.resolve({ ...active, active: false, version: 2 });
      await archive.promise;
    });
    expect(archiveCalls).toHaveLength(1);
  });

  it.each([
    ["edit", "audience change"],
    ["archive", "audience change"],
    ["edit", "same-workspace session generation"],
    ["archive", "same-workspace session generation"],
    ["edit", "unmount"],
    ["archive", "unmount"],
  ] as const)(
    "ignores a pending angle %s response after %s",
    async (operation, scopeChange) => {
      const active = angle("late-scope-mutation", "Scope A angle");
      const changed = {
        ...active,
        name: "Late mutation result",
        description: "Late mutation result description",
        version: 2,
        active: operation !== "archive",
      };
      const mutation = deferred<ReturnType<typeof angle>>();
      let mutationCalls = 0;
      const notify = vi.fn();
      let audienceAReads = 0;
      planningFetch.mockImplementation((path: string, init?: RequestInit) => {
        if (path === campaignPath)
          return Promise.resolve(campaign({ angleIds: [active.id] }));
        if (path === "/api/planning/audiences")
          return Promise.resolve({ items: [audienceA, audienceB] });
        if (path === "/api/planning/objective")
          return Promise.resolve({ text: "Goal", version: 1 });
        if (path.startsWith("/api/planning/angles?") && !init?.method) {
          const requestedAudience =
            readPath(path).searchParams.get("audienceId");
          if (requestedAudience === audienceB.id)
            return Promise.resolve({
              items: [angle("scope-b-angle", "Scope B angle")],
              nextCursor: null,
            });
          audienceAReads += 1;
          return Promise.resolve({ items: [active], nextCursor: null });
        }
        if (
          path ===
            `/api/planning/angles/${active.id}${operation === "archive" ? "/archive" : ""}` &&
          init?.method === (operation === "archive" ? "POST" : "PATCH")
        ) {
          mutationCalls += 1;
          return mutation.promise;
        }
        throw new Error(`Unexpected Planning request: ${path}`);
      });

      const view = render(
        <Strategy path="/strategy/campaign/campaign-1" notify={notify} />,
      );
      await screen.findByText("Scope A angle description", { exact: true });
      if (operation === "edit") {
        fireEvent.click(screen.getByRole("button", { name: "Edit angle" }));
        fireEvent.change(
          within(
            screen.getByRole("form", { name: "Edit angle Scope A angle" }),
          ).getByRole("textbox", { name: "Angle name" }),
          { target: { value: "Late mutation result" } },
        );
        fireEvent.click(screen.getByRole("button", { name: "Save angle" }));
      } else {
        fireEvent.click(screen.getByRole("button", { name: "Archive angle" }));
        fireEvent.click(
          screen.getByRole("button", { name: "Confirm archive" }),
        );
      }
      await waitFor(() => expect(mutationCalls).toBe(1));

      if (scopeChange === "audience change") {
        fireEvent.change(screen.getByRole("combobox", { name: "Audience" }), {
          target: { value: audienceB.id },
        });
        await screen.findByText("Scope B angle description", { exact: true });
      } else if (scopeChange === "same-workspace session generation") {
        setGeneration(2);
        view.rerender(
          <Strategy path="/strategy/campaign/campaign-1" notify={notify} />,
        );
        await waitFor(() => expect(audienceAReads).toBeGreaterThan(1));
        await screen.findByText("Scope A angle description", { exact: true });
      } else {
        view.unmount();
      }

      await act(async () => {
        mutation.resolve(changed);
        await mutation.promise;
      });

      expect(notify).not.toHaveBeenCalled();
      if (scopeChange === "audience change") {
        expect(
          screen.getByRole("checkbox", { name: /Scope B angle/ }),
        ).toBeTruthy();
        expect(
          screen.queryByText("Late mutation result description", {
            exact: true,
          }),
        ).toBeNull();
      } else if (scopeChange === "same-workspace session generation") {
        expect(
          screen.queryByText("Late mutation result description", {
            exact: true,
          }),
        ).toBeNull();
      }
    },
  );

  it.each(["edit", "archive"] as const)(
    "does not let a stale angle page overwrite a successful %s mutation",
    async (operation) => {
      const original = angle(
        `stale-read-${operation}`,
        `Read race ${operation}`,
      );
      const updated = {
        ...original,
        name: `Fresh ${operation} angle`,
        description: `Fresh ${operation} description`,
        version: 2,
      };
      const archived = { ...original, active: false, version: 2 };
      const oldPage = deferred<{
        items: ReturnType<typeof angle>[];
        nextCursor: string | null;
      }>();
      const archiveCalls: RequestInit[] = [];
      let mutationCalls = 0;
      let currentAngle = original;
      let angleReads = 0;
      planningFetch.mockImplementation((path: string, init?: RequestInit) => {
        if (path === campaignPath)
          return Promise.resolve(campaign({ angleIds: [original.id] }));
        if (path === "/api/planning/audiences")
          return Promise.resolve({ items: [audienceA] });
        if (path === "/api/planning/objective")
          return Promise.resolve({ text: "Goal", version: 1 });
        if (
          path === `/api/planning/angles/${original.id}` &&
          init?.method === "PATCH"
        ) {
          mutationCalls += 1;
          currentAngle = updated;
          return Promise.resolve(updated);
        }
        if (
          path === `/api/planning/angles/${original.id}/archive` &&
          init?.method === "POST"
        ) {
          archiveCalls.push(init);
          mutationCalls += 1;
          currentAngle = archived;
          return Promise.resolve(archived);
        }
        if (path.startsWith("/api/planning/angles?") && !init?.method) {
          angleReads += 1;
          const cursor = readPath(path).searchParams.get("cursor");
          if (cursor) return oldPage.promise;
          if (angleReads === 1)
            return Promise.resolve({ items: [original], nextCursor: "older" });
          return Promise.resolve({
            items: operation === "edit" ? [currentAngle] : [],
            nextCursor: "older",
          });
        }
        throw new Error(`Unexpected Planning request: ${path}`);
      });

      render(
        <Strategy path="/strategy/campaign/campaign-1" notify={vi.fn()} />,
      );
      await screen.findByText(`${original.name} description`, { exact: true });
      fireEvent.click(screen.getByRole("button", { name: "Load more angles" }));
      await waitFor(() => expect(angleReads).toBe(2));
      if (operation === "edit") {
        fireEvent.click(screen.getByRole("button", { name: "Edit angle" }));
        const editForm = screen.getByRole("form", {
          name: `Edit angle ${original.name}`,
        });
        fireEvent.change(
          within(editForm).getByRole("textbox", { name: "Angle name" }),
          { target: { value: updated.name } },
        );
        fireEvent.change(
          within(editForm).getByRole("textbox", { name: "What it says" }),
          { target: { value: updated.description } },
        );
        fireEvent.click(screen.getByRole("button", { name: "Save angle" }));
      } else {
        fireEvent.click(screen.getByRole("button", { name: "Archive angle" }));
        fireEvent.click(
          screen.getByRole("button", { name: "Confirm archive" }),
        );
      }
      await waitFor(() => expect(mutationCalls).toBe(1));
      if (operation === "edit")
        await screen.findByText(updated.description, { exact: true });
      else await waitFor(() => expect(archiveCalls).toHaveLength(1));

      await act(async () => {
        oldPage.resolve({ items: [original], nextCursor: null });
        await oldPage.promise;
      });
      if (operation === "edit") {
        expect(
          screen.getByText(updated.description, { exact: true }),
        ).toBeTruthy();
        expect(
          screen.queryByText(original.description, { exact: true }),
        ).toBeNull();
      } else {
        expect(
          screen.queryByRole("checkbox", { name: new RegExp(original.name) }),
        ).toBeNull();
      }
      expect(angleReads).toBeGreaterThanOrEqual(3);
    },
  );

  it("rejects a brief whose ID differs from the campaign's saved brief ID", async () => {
    planningFetch.mockImplementation((path: string, init?: RequestInit) => {
      if (path === campaignPath)
        return Promise.resolve(
          campaign({
            state: "approved",
            currentStep: 5,
            reviewBriefId: "expected-brief",
          }),
        );
      if (path === "/api/planning/audiences")
        return Promise.resolve({ items: [audienceA] });
      if (path === "/api/planning/objective")
        return Promise.resolve({ text: "Live goal", version: 1 });
      if (path.startsWith("/api/planning/angles?") && !init?.method)
        return Promise.resolve({ items: [], nextCursor: null });
      if (path === "/api/planning/briefs/expected-brief")
        return Promise.resolve({
          id: "different-brief",
          campaignId: "campaign-1",
          revision: 2,
          sourceCampaignVersion: 3,
          schemaVersion: 1,
          snapshot: {
            objective: { text: "Wrong revision goal", version: 1 },
            audience: { id: audienceA.id, label: "Audience A", version: 1 },
            angles: [],
            accounts: [],
            channel: "organic",
            format: "video",
            pace: "daily",
            spokenCaptions: false,
          },
          createdAt: "2026-10-30T00:00:00Z",
        });
      throw new Error(`Unexpected Planning request: ${path}`);
    });

    render(<Strategy path="/strategy/campaign/campaign-1" notify={vi.fn()} />);
    expect(
      await screen.findByText(/does not match this campaign revision/i),
    ).toBeTruthy();
    expect(
      screen.queryByText("Wrong revision goal", { exact: true }),
    ).toBeNull();
    expect(screen.queryByText("Live goal", { exact: true })).toBeNull();
  });

  it("ignores a late brief response after the workspace scope changes", async () => {
    const staleBrief = deferred<Record<string, unknown>>();
    const currentBrief = deferred<Record<string, unknown>>();
    let briefReads = 0;
    planningFetch.mockImplementation((path: string, init?: RequestInit) => {
      if (path === campaignPath)
        return Promise.resolve(
          campaign({
            state: "approved",
            currentStep: 5,
            reviewBriefId: "scope-brief",
          }),
        );
      if (path === "/api/planning/audiences")
        return Promise.resolve({ items: [audienceA] });
      if (path === "/api/planning/objective")
        return Promise.resolve({ text: "Live goal", version: 1 });
      if (path.startsWith("/api/planning/angles?") && !init?.method)
        return Promise.resolve({ items: [], nextCursor: null });
      if (path === "/api/planning/briefs/scope-brief") {
        briefReads += 1;
        return briefReads === 1 ? staleBrief.promise : currentBrief.promise;
      }
      throw new Error(`Unexpected Planning request: ${path}`);
    });

    const view = render(
      <Strategy path="/strategy/campaign/campaign-1" notify={vi.fn()} />,
    );
    await screen.findByText("Loading immutable brief revision…");
    setWorkspaceId("workspace-session-changed");
    view.rerender(
      <Strategy path="/strategy/campaign/campaign-1" notify={vi.fn()} />,
    );
    await waitFor(() => expect(briefReads).toBe(2));
    await act(async () => {
      staleBrief.resolve({
        id: "scope-brief",
        campaignId: "campaign-1",
        revision: 1,
        sourceCampaignVersion: 1,
        schemaVersion: 1,
        snapshot: {
          objective: { text: "Stale scope snapshot", version: 1 },
          audience: { id: audienceA.id, label: "Audience A", version: 1 },
          angles: [],
          accounts: [],
          channel: "organic",
          format: "video",
          pace: "daily",
          spokenCaptions: false,
        },
        createdAt: "2026-10-30T00:00:00Z",
      });
      await staleBrief.promise;
    });
    expect(
      screen.queryByText("Stale scope snapshot", { exact: true }),
    ).toBeNull();
    expect(screen.getByText("Loading immutable brief revision…")).toBeTruthy();
    await act(async () => {
      currentBrief.resolve({
        id: "scope-brief",
        campaignId: "campaign-1",
        revision: 2,
        sourceCampaignVersion: 2,
        schemaVersion: 1,
        snapshot: {
          objective: { text: "Current scope snapshot", version: 1 },
          audience: { id: audienceA.id, label: "Audience A", version: 1 },
          angles: [],
          accounts: [],
          channel: "organic",
          format: "video",
          pace: "daily",
          spokenCaptions: false,
        },
        createdAt: "2026-10-30T00:00:00Z",
      });
      await currentBrief.promise;
    });
    expect(
      screen.getByText("Current scope snapshot", { exact: true }),
    ).toBeTruthy();
  });

  it("ignores a late brief response after navigation to another campaign", async () => {
    const oldBrief = deferred<Record<string, unknown>>();
    const newSnapshot = {
      objective: { text: "New campaign goal", version: 1 },
      audience: { id: audienceA.id, label: "Audience A", version: 1 },
      angles: [],
      accounts: [],
      channel: "organic",
      format: "video",
      pace: "daily",
      spokenCaptions: false,
    };
    planningFetch.mockImplementation((path: string, init?: RequestInit) => {
      if (path === campaignPath)
        return Promise.resolve(
          campaign({
            state: "approved",
            currentStep: 5,
            reviewBriefId: "old-brief",
          }),
        );
      if (path === "/api/planning/campaigns/campaign-2")
        return Promise.resolve(
          campaign({
            id: "campaign-2",
            state: "approved",
            currentStep: 5,
            reviewBriefId: "new-brief",
          }),
        );
      if (path === "/api/planning/audiences")
        return Promise.resolve({ items: [audienceA] });
      if (path === "/api/planning/objective")
        return Promise.resolve({ text: "Live goal", version: 1 });
      if (path.startsWith("/api/planning/angles?") && !init?.method)
        return Promise.resolve({ items: [], nextCursor: null });
      if (path === "/api/planning/briefs/old-brief") return oldBrief.promise;
      if (path === "/api/planning/briefs/new-brief")
        return Promise.resolve({
          id: "new-brief",
          campaignId: "campaign-2",
          revision: 2,
          sourceCampaignVersion: 3,
          schemaVersion: 1,
          snapshot: newSnapshot,
          createdAt: "2026-10-30T00:00:00Z",
        });
      throw new Error(`Unexpected Planning request: ${path}`);
    });

    const view = render(
      <Strategy path="/strategy/campaign/campaign-1" notify={vi.fn()} />,
    );
    await screen.findByText("Loading immutable brief revision…");
    view.rerender(
      <Strategy path="/strategy/campaign/campaign-2" notify={vi.fn()} />,
    );
    expect(
      await screen.findByText("New campaign goal", { exact: true }),
    ).toBeTruthy();
    await act(async () => {
      oldBrief.resolve({
        id: "old-brief",
        campaignId: "campaign-1",
        revision: 1,
        sourceCampaignVersion: 1,
        schemaVersion: 1,
        snapshot: {
          ...newSnapshot,
          objective: { text: "Stale old campaign goal", version: 1 },
        },
        createdAt: "2026-10-30T00:00:00Z",
      });
      await oldBrief.promise;
    });
    expect(
      screen.queryByText("Stale old campaign goal", { exact: true }),
    ).toBeNull();
    expect(screen.getByText("New campaign goal", { exact: true })).toBeTruthy();
  });

  it("ignores a late brief response after the campaign's brief pointer is cleared", async () => {
    const pendingBrief = deferred<Record<string, unknown>>();
    let currentCampaign = campaign({
      state: "approved",
      currentStep: 5,
      reviewBriefId: "revise-brief",
    });
    planningFetch.mockImplementation((path: string, init?: RequestInit) => {
      if (path === campaignPath) return Promise.resolve(currentCampaign);
      if (path === "/api/planning/audiences")
        return Promise.resolve({ items: [audienceA] });
      if (path === "/api/planning/objective")
        return Promise.resolve({ text: "Live goal", version: 1 });
      if (path.startsWith("/api/planning/angles?") && !init?.method)
        return Promise.resolve({ items: [], nextCursor: null });
      if (path === "/api/planning/briefs/revise-brief")
        return pendingBrief.promise;
      if (path === `${campaignPath}/revise` && init?.method === "POST") {
        currentCampaign = campaign({
          state: "draft",
          currentStep: 1,
          reviewBriefId: null,
        });
        return Promise.resolve({ campaign: currentCampaign });
      }
      throw new Error(`Unexpected Planning request: ${path}`);
    });

    render(<Strategy path="/strategy/campaign/campaign-1" notify={vi.fn()} />);
    await screen.findByText("Loading immutable brief revision…");
    fireEvent.click(screen.getByRole("button", { name: "Revise" }));
    await screen.findByRole("heading", { name: "Plan a campaign" });
    await act(async () => {
      pendingBrief.resolve({
        id: "revise-brief",
        campaignId: "campaign-1",
        revision: 1,
        sourceCampaignVersion: 1,
        schemaVersion: 1,
        snapshot: {
          objective: { text: "Stale approved goal", version: 1 },
          audience: { id: audienceA.id, label: "Audience A", version: 1 },
          angles: [],
          accounts: [],
          channel: "organic",
          format: "video",
          pace: "daily",
          spokenCaptions: false,
        },
        createdAt: "2026-10-30T00:00:00Z",
      });
      await pendingBrief.promise;
    });
    expect(
      screen.queryByText("Stale approved goal", { exact: true }),
    ).toBeNull();
    expect(screen.getByText("Plan a campaign", { exact: true })).toBeTruthy();
  });
});

function campaignTransport() {
  const transport = planningFetch.getMockImplementation();
  if (!transport) throw new Error("Campaign transport fixture missing");
  return transport;
}

describe("Manual campaign start recovery", () => {
  afterEach(() => {
    cleanup();
    vi.restoreAllMocks();
  });
  beforeEach(() => {
    planningFetch.mockReset();
    navigation.push.mockReset();
    setGeneration(1);
    setWorkspaceId("workspace-1");
    resetIdempotencyKey();
    sessionStorage.clear();
    clearCampaignStartMemory();
    planningFetch.mockImplementation(
      async (path: string, init?: RequestInit) => {
        if (init?.method === "POST")
          return { id: "11111111-1111-4111-8111-111111111111" };
        if (path.endsWith("audiences"))
          return {
            items: [
              {
                id: "22222222-2222-4222-8222-222222222222",
                label: "Audience",
                version: 1,
                active: true,
              },
            ],
          };
        if (path.endsWith("campaigns")) return { items: [] };
        return null;
      },
    );
  });
  const entries = [
    ["/strategy/new", "Plan for this audience"],
    ["/strategy/22222222-2222-4222-8222-222222222222/plan", "Open planner"],
  ];
  it.each(entries)("serializes held clicks at %s", async (path, label) => {
    const held = deferred<{ id: string }>();
    const original = campaignTransport();
    planningFetch.mockImplementation((url: string, init?: RequestInit) =>
      init?.method === "POST" ? held.promise : original(url, init),
    );
    render(<Strategy path={path} notify={vi.fn()} />);
    const button = await screen.findByRole("button", { name: label });
    fireEvent.click(button);
    fireEvent.click(button);
    expect(
      planningFetch.mock.calls.filter(([, init]) => init?.method === "POST"),
    ).toHaveLength(1);
    await act(async () =>
      held.resolve({ id: "11111111-1111-4111-8111-111111111111" }),
    );
  });
  it.each(entries)(
    "replays the committed lost command at %s",
    async (path, label) => {
      const original = campaignTransport();
      const committed = new Map<string, { id: string }>();
      let replyLost = false;
      planningFetch.mockImplementation((url: string, init?: RequestInit) => {
        if (init?.method === "POST") {
          const key = (init.headers as Record<string, string>)[
            "Idempotency-Key"
          ];
          let campaign = committed.get(key);
          if (!campaign) {
            campaign = { id: crypto.randomUUID() };
            committed.set(key, campaign);
          }
          if (!replyLost) {
            replyLost = true;
            return Promise.reject(new TypeError("lost committed reply"));
          }
          return Promise.resolve(campaign);
        }
        if (url.endsWith("campaigns"))
          return Promise.resolve({ items: [...committed.values()] });
        return original(url, init);
      });
      render(<Strategy path={path} notify={vi.fn()} />);
      fireEvent.click(await screen.findByRole("button", { name: label }));
      fireEvent.click(
        await screen.findByRole("button", {
          name: "Retry exact campaign start",
        }),
      );
      await waitFor(() => expect(navigation.push).toHaveBeenCalled());
      const writes = planningFetch.mock.calls.filter(
        ([, init]) => init?.method === "POST",
      );
      expect(writes).toHaveLength(2);
      expect(writes[1][1]).toEqual(writes[0][1]);
      expect(committed.size).toBe(1);
      expect(navigation.push).toHaveBeenCalledWith(
        `/strategy/campaign/${[...committed.values()][0].id}`,
      );
    },
  );

  it("retains held ownership across a same-authority focus remount and distinguishes acknowledged success", async () => {
    const held = deferred<{ id: string }>();
    const original = campaignTransport();
    planningFetch.mockImplementation((url: string, init?: RequestInit) =>
      init?.method === "POST" ? held.promise : original(url, init),
    );
    const view = render(<Strategy path={entries[0][0]} notify={vi.fn()} />);
    fireEvent.click(await screen.findByRole("button", { name: entries[0][1] }));
    view.unmount();
    setGeneration(2);
    render(<Strategy path={entries[0][0]} notify={vi.fn()} />);
    expect(
      (
        await screen.findByRole("button", {
          name: "Retry exact campaign start",
        })
      ).hasAttribute("disabled"),
    ).toBe(true);
    await act(async () =>
      held.resolve({ id: "11111111-1111-4111-8111-111111111111" }),
    );
    expect(navigation.push).not.toHaveBeenCalled();
    fireEvent.click(
      await screen.findByRole("button", { name: "Open created campaign" }),
    );
    expect(navigation.push).toHaveBeenCalledWith(
      "/strategy/campaign/11111111-1111-4111-8111-111111111111",
    );
    expect(
      planningFetch.mock.calls.filter(([, i]) => i?.method === "POST"),
    ).toHaveLength(1);
  });
  it("recovers a lost reply after memory loss from only the ID command on this device", async () => {
    const original = campaignTransport();
    let writes = 0;
    planningFetch.mockImplementation((url: string, init?: RequestInit) =>
      init?.method === "POST" && ++writes === 1
        ? Promise.reject(new Error("lost"))
        : original(url, init),
    );
    const view = render(<Strategy path={entries[0][0]} notify={vi.fn()} />);
    fireEvent.click(await screen.findByRole("button", { name: entries[0][1] }));
    await screen.findByText(/may already have been created/);
    view.unmount();
    clearCampaignStartMemory();
    setGeneration(2);
    render(<Strategy path={entries[1][0]} notify={vi.fn()} />);
    fireEvent.click(
      await screen.findByRole("button", { name: "Retry exact campaign start" }),
    );
    await waitFor(() => expect(navigation.push).toHaveBeenCalled());
    const commands = planningFetch.mock.calls.filter(
      ([, i]) => i?.method === "POST",
    );
    expect(commands[1][1]).toEqual(commands[0][1]);
    expect(
      sessionStorage.getItem(sessionStorage.key(0) ?? "missing-marker"),
    ).not.toContain("Audience");
  });
  it("blocks a different audience entry during unresolved creation and rejects the old page follow-up", async () => {
    const held = deferred<{ id: string }>();
    const original = campaignTransport();
    planningFetch.mockImplementation((url: string, init?: RequestInit) =>
      init?.method === "POST" ? held.promise : original(url, init),
    );
    const view = render(<Strategy path={entries[1][0]} notify={vi.fn()} />);
    fireEvent.click(screen.getByRole("button", { name: "Open planner" }));
    view.rerender(
      <Strategy
        path="/strategy/33333333-3333-4333-8333-333333333333/plan"
        notify={vi.fn()}
      />,
    );
    fireEvent.click(screen.getByRole("button", { name: "Open planner" }));
    await act(async () =>
      held.resolve({ id: "11111111-1111-4111-8111-111111111111" }),
    );
    expect(navigation.push).not.toHaveBeenCalled();
    expect(
      planningFetch.mock.calls.filter(([, i]) => i?.method === "POST"),
    ).toHaveLength(1);
  });
  it.each(["actor", "session", "role", "joinedAt", "workspace", "denied"])(
    "suppresses late navigation and recovery after %s changes",
    async (change) => {
      const held = deferred<{ id: string }>();
      const original = campaignTransport();
      planningFetch.mockImplementation((url: string, init?: RequestInit) =>
        init?.method === "POST" ? held.promise : original(url, init),
      );
      const view = render(<Strategy path={entries[1][0]} notify={vi.fn()} />);
      fireEvent.click(screen.getByRole("button", { name: "Open planner" }));
      if (change === "workspace") setWorkspaceId("workspace-2");
      else if (change === "denied") researchHarness.status = "error";
      else
        researchHarness[change as "actor" | "session" | "role" | "joinedAt"] =
          "changed";
      setGeneration(2);
      view.rerender(<Strategy path={entries[1][0]} notify={vi.fn()} />);
      await act(async () =>
        held.resolve({ id: "11111111-1111-4111-8111-111111111111" }),
      );
      expect(navigation.push).not.toHaveBeenCalled();
      expect(
        screen.queryByRole("button", { name: "Open created campaign" }),
      ).toBeNull();
    },
  );
  it("requires a pre-send warning when device persistence fails and still supports memory-only exact retry", async () => {
    const failure = vi
      .spyOn(Storage.prototype, "setItem")
      .mockImplementation(() => {
        throw new DOMException("quota", "QuotaExceededError");
      });
    render(<Strategy path={entries[1][0]} notify={vi.fn()} />);
    fireEvent.click(screen.getByRole("button", { name: "Open planner" }));
    expect(
      planningFetch.mock.calls.filter(([, i]) => i?.method === "POST"),
    ).toHaveLength(0);
    fireEvent.click(
      await screen.findByRole("checkbox", {
        name: /continue using page memory only/i,
      }),
    );
    fireEvent.click(
      screen.getByRole("button", { name: "Retry exact campaign start" }),
    );
    await waitFor(() => expect(navigation.push).toHaveBeenCalled());
    failure.mockRestore();
  });
  it("never resends an expired command, and requires explicit review before a separate key", async () => {
    const original = campaignTransport();
    planningFetch.mockImplementation((url: string, init?: RequestInit) =>
      init?.method === "POST"
        ? Promise.reject(new Error("lost"))
        : original(url, init),
    );
    const view = render(<Strategy path={entries[1][0]} notify={vi.fn()} />);
    fireEvent.click(screen.getByRole("button", { name: "Open planner" }));
    await screen.findByText(/may already have been created/);
    const now = vi
      .spyOn(Date, "now")
      .mockReturnValue(Date.now() + 24 * 60 * 60 * 1000);
    fireEvent.click(
      screen.getByRole("button", { name: "Retry exact campaign start" }),
    );
    expect(
      planningFetch.mock.calls.filter(([, i]) => i?.method === "POST"),
    ).toHaveLength(1);
    fireEvent.click(
      screen.getByRole("checkbox", { name: /I reviewed saved campaigns/ }),
    );
    fireEvent.click(
      screen.getByRole("button", { name: "Prepare a separate campaign" }),
    );
    now.mockRestore();
    view.rerender(<Strategy path={entries[1][0]} notify={vi.fn()} />);
    fireEvent.click(screen.getByRole("button", { name: "Open planner" }));
    await waitFor(() =>
      expect(
        planningFetch.mock.calls.filter(([, i]) => i?.method === "POST"),
      ).toHaveLength(2),
    );
    const commands = planningFetch.mock.calls.filter(
      ([, i]) => i?.method === "POST",
    );
    expect(commands[1][1].headers).not.toEqual(commands[0][1].headers);
  });
  it("keeps a replaced device marker and blocks exact retry rather than overwriting it", async () => {
    const original = campaignTransport();
    planningFetch.mockImplementation((url: string, init?: RequestInit) =>
      init?.method === "POST"
        ? Promise.reject(new Error("lost"))
        : original(url, init),
    );
    const view = render(<Strategy path={entries[1][0]} notify={vi.fn()} />);
    fireEvent.click(screen.getByRole("button", { name: "Open planner" }));
    await screen.findByText(/may already have been created/);
    const key = sessionStorage.key(0) ?? "missing-marker";
    sessionStorage.setItem(key, "replacement");
    view.rerender(<Strategy path={entries[1][0]} notify={vi.fn()} />);
    fireEvent.click(
      screen.getByRole("button", { name: "Retry exact campaign start" }),
    );
    expect(sessionStorage.getItem(key)).toBe("replacement");
    expect(
      planningFetch.mock.calls.filter(([, i]) => i?.method === "POST"),
    ).toHaveLength(1);
  });

  it("preserves unreadable recovery until explicit page-memory risk review and never sends automatically", async () => {
    const storage = vi
      .spyOn(Storage.prototype, "getItem")
      .mockImplementation(() => {
        throw new Error("blocked");
      });
    render(<Strategy path={entries[1][0]} notify={vi.fn()} />);
    fireEvent.click(screen.getByRole("button", { name: "Open planner" }));
    expect(
      planningFetch.mock.calls.filter(([, i]) => i?.method === "POST"),
    ).toHaveLength(0);
    fireEvent.click(
      screen.getByRole("checkbox", {
        name: /continue using page memory only/i,
      }),
    );
    expect(
      planningFetch.mock.calls.filter(([, i]) => i?.method === "POST"),
    ).toHaveLength(0);
    fireEvent.click(screen.getByRole("button", { name: "Open planner" }));
    await waitFor(() => expect(navigation.push).toHaveBeenCalled());
    storage.mockRestore();
  });
  it("does not accept a malformed acknowledgement or automatically dispatch after focus", async () => {
    const original = campaignTransport();
    planningFetch.mockImplementation((url: string, init?: RequestInit) =>
      init?.method === "POST"
        ? Promise.resolve({ id: "not-an-id" })
        : original(url, init),
    );
    const view = render(<Strategy path={entries[1][0]} notify={vi.fn()} />);
    fireEvent.click(screen.getByRole("button", { name: "Open planner" }));
    await screen.findByText(/may already have been created/);
    view.unmount();
    setGeneration(2);
    render(<Strategy path={entries[1][0]} notify={vi.fn()} />);
    fireEvent(window, new Event("focus"));
    fireEvent(window, new Event("online"));
    expect(navigation.push).not.toHaveBeenCalled();
    expect(
      planningFetch.mock.calls.filter(([, i]) => i?.method === "POST"),
    ).toHaveLength(1);
  });
  it("keeps a held command locked even after the retry window expires", async () => {
    const held = deferred<{ id: string }>();
    const original = campaignTransport();
    planningFetch.mockImplementation((url: string, init?: RequestInit) =>
      init?.method === "POST" ? held.promise : original(url, init),
    );
    const view = render(<Strategy path={entries[1][0]} notify={vi.fn()} />);
    fireEvent.click(screen.getByRole("button", { name: "Open planner" }));
    view.unmount();
    const now = vi
      .spyOn(Date, "now")
      .mockReturnValue(Date.now() + 25 * 60 * 60 * 1000);
    render(<Strategy path={entries[0][0]} notify={vi.fn()} />);
    fireEvent.click(await screen.findByRole("button", { name: entries[0][1] }));
    expect(
      screen.queryByRole("button", { name: "Prepare a separate campaign" }),
    ).toBeNull();
    expect(
      planningFetch.mock.calls.filter(([, i]) => i?.method === "POST"),
    ).toHaveLength(1);
    await act(async () => held.reject(new Error("lost")));
    now.mockRestore();
  });
  it.each([false, true])(
    "independent late completion after path departure, returned=%s",
    async (returned) => {
      const held = deferred<{ id: string }>();
      const original = campaignTransport();
      planningFetch.mockImplementation((url: string, init?: RequestInit) =>
        init?.method === "POST" ? held.promise : original(url, init),
      );
      const pathA = entries[1][0],
        pathB = "/strategy/33333333-3333-4333-8333-333333333333/plan";
      const view = render(<Strategy path={pathA} notify={vi.fn()} />);
      fireEvent.click(screen.getByRole("button", { name: "Open planner" }));
      view.rerender(<Strategy path={pathB} notify={vi.fn()} />);
      if (returned) view.rerender(<Strategy path={pathA} notify={vi.fn()} />);
      await act(async () =>
        held.resolve({ id: "11111111-1111-4111-8111-111111111111" }),
      );
      expect(navigation.push).not.toHaveBeenCalled();
      expect(
        planningFetch.mock.calls.filter(([, init]) => init?.method === "POST"),
      ).toHaveLength(1);
      expect(
        screen.getByRole("button", { name: "Open created campaign" }),
      ).toBeTruthy();
    },
  );
  it.each(["removed", "malformed"] as const)(
    "independent changed device %s keeps duplicate-risk review before new intent",
    async (mode) => {
      const original = campaignTransport();
      planningFetch.mockImplementation((url: string, init?: RequestInit) =>
        init?.method === "POST"
          ? Promise.reject(Error("Synthetic lost response"))
          : original(url, init),
      );
      const view = render(<Strategy path={entries[1][0]} notify={vi.fn()} />);
      fireEvent.click(screen.getByRole("button", { name: "Open planner" }));
      await screen.findByText(/may already have been created/);
      const first = planningFetch.mock.calls.find(
        ([, init]) => init?.method === "POST",
      )?.[1];
      const storageKey = sessionStorage.key(0) ?? "";
      if (mode === "removed") sessionStorage.removeItem(storageKey);
      else sessionStorage.setItem(storageKey, "malformed");
      view.rerender(<Strategy path={entries[1][0]} notify={vi.fn()} />);
      fireEvent.click(
        screen.getByRole("button", { name: "Read current campaign recovery" }),
      );
      expect(
        screen.getByRole("button", { name: "Open planner" }),
      ).toHaveProperty("disabled", true);
      expect(
        screen.getByRole("checkbox", { name: /I reviewed saved campaigns/ }),
      ).toHaveProperty("checked", false);
      fireEvent.click(screen.getByRole("button", { name: "Open planner" }));
      expect(
        planningFetch.mock.calls.filter(([, init]) => init?.method === "POST"),
      ).toHaveLength(1);
      expect(first?.body).toBe(
        JSON.stringify({ audienceId: "22222222-2222-4222-8222-222222222222" }),
      );
    },
  );
  it("rechecks missing-marker recovery at dispatch without overwriting a later replacement", async () => {
    const original = campaignTransport();
    planningFetch.mockImplementation((url: string, init?: RequestInit) =>
      init?.method === "POST"
        ? Promise.reject(new Error("lost"))
        : original(url, init),
    );
    const view = render(<Strategy path={entries[1][0]} notify={vi.fn()} />);
    fireEvent.click(screen.getByRole("button", { name: "Open planner" }));
    await screen.findByText(/may already have been created/);
    const key = sessionStorage.key(0) ?? "missing";
    sessionStorage.removeItem(key);
    view.rerender(<Strategy path={entries[1][0]} notify={vi.fn()} />);
    fireEvent.click(
      screen.getByRole("button", { name: "Read current campaign recovery" }),
    );
    expect(
      screen.getByRole("button", { name: "Retry exact campaign start" }),
    ).toHaveProperty("disabled", false);
    sessionStorage.setItem(key, "newer replacement");
    fireEvent.click(
      screen.getByRole("button", { name: "Retry exact campaign start" }),
    );
    expect(sessionStorage.getItem(key)).toBe("newer replacement");
    expect(
      planningFetch.mock.calls.filter(([, init]) => init?.method === "POST"),
    ).toHaveLength(1);
  });
  it.each([
    "empty",
    "campaignArray",
    "audienceArray",
    "invalidKey",
    "outerArray",
    "unexpectedField",
    "fractionalTime",
  ] as const)(
    "malformed campaign recovery marker %s is never treated as a valid intent",
    async (mode) => {
      const audienceId = "22222222-2222-4222-8222-222222222222";
      const marker: Record<string, unknown> = {
        version: 1,
        key: crypto.randomUUID(),
        body: JSON.stringify({ audienceId }),
        at: Date.now(),
      };
      if (mode === "campaignArray")
        marker.campaignId = ["11111111-1111-4111-8111-111111111111"];
      if (mode === "audienceArray")
        marker.body = JSON.stringify({ audienceId: [audienceId] });
      if (mode === "invalidKey") marker.key = "not-a-uuid";
      if (mode === "unexpectedField") marker.note = "not command metadata";
      if (mode === "fractionalTime") marker.at = Date.now() - 0.5;
      const storageKey = `fastlane:campaign-start:v1:${JSON.stringify([researchHarness.actor, researchHarness.session, getWorkspaceId(), researchHarness.role, researchHarness.joinedAt])}`;
      sessionStorage.setItem(
        storageKey,
        mode === "empty"
          ? ""
          : JSON.stringify(mode === "outerArray" ? [marker] : marker),
      );
      render(<Strategy path={entries[1][0]} notify={vi.fn()} />);
      expect(
        screen.getByRole("button", { name: "Open planner" }),
      ).toHaveProperty("disabled", true);
      expect(
        screen.queryByRole("button", { name: "Open created campaign" }),
      ).toBeNull();
      expect(
        screen.queryByRole("button", { name: "Retry exact campaign start" }),
      ).toBeNull();
      expect(
        planningFetch.mock.calls.filter(([, init]) => init?.method === "POST"),
      ).toHaveLength(0);
    },
  );
  it.each(["audienceArray", "invalidKey"] as const)(
    "malformed campaign recovery %s cannot dispatch even after an explicit retry click",
    async (mode) => {
      const audienceId = "22222222-2222-4222-8222-222222222222";
      const marker = {
        version: 1,
        key: mode === "invalidKey" ? "not-a-uuid" : crypto.randomUUID(),
        body: JSON.stringify({
          audienceId: mode === "audienceArray" ? [audienceId] : audienceId,
        }),
        at: Date.now(),
      };
      const key = `fastlane:campaign-start:v1:${JSON.stringify([researchHarness.actor, researchHarness.session, getWorkspaceId(), researchHarness.role, researchHarness.joinedAt])}`;
      sessionStorage.setItem(key, JSON.stringify(marker));
      render(<Strategy path={entries[1][0]} notify={vi.fn()} />);
      const retry = screen.queryByRole("button", {
        name: "Retry exact campaign start",
      });
      if (retry) fireEvent.click(retry);
      await act(async () => {});
      expect(
        planningFetch.mock.calls.filter(([, init]) => init?.method === "POST"),
      ).toHaveLength(0);
    },
  );
  it.each(["rerender", "dispatch"])(
    "memory-only fallback cannot ignore a later device replacement at %s",
    async (timing) => {
      const original = campaignTransport();
      planningFetch.mockImplementation((url: string, init?: RequestInit) =>
        init?.method === "POST"
          ? Promise.reject(Error("Synthetic unconfirmed request"))
          : original(url, init),
      );
      const unavailable = vi
        .spyOn(Storage.prototype, "setItem")
        .mockImplementation(() => {
          throw Error("Storage blocked");
        });
      const view = render(<Strategy path={entries[1][0]} notify={vi.fn()} />);
      fireEvent.click(screen.getByRole("button", { name: "Open planner" }));
      fireEvent.click(
        screen.getByRole("checkbox", {
          name: /continue using page memory only/i,
        }),
      );
      fireEvent.click(
        screen.getByRole("button", { name: "Retry exact campaign start" }),
      );
      await screen.findByText(/may already have been created/);
      unavailable.mockRestore();
      const key = `fastlane:campaign-start:v1:${JSON.stringify([researchHarness.actor, researchHarness.session, getWorkspaceId(), researchHarness.role, researchHarness.joinedAt])}`;
      const replacement = JSON.stringify({
        version: 1,
        key: crypto.randomUUID(),
        body: JSON.stringify({
          audienceId: "33333333-3333-4333-8333-333333333333",
        }),
        at: Date.now(),
      });
      sessionStorage.setItem(key, replacement);
      if (timing === "rerender")
        view.rerender(<Strategy path={entries[1][0]} notify={vi.fn()} />);
      fireEvent.click(
        screen.getByRole("button", { name: "Retry exact campaign start" }),
      );
      await act(async () => {});
      expect(sessionStorage.getItem(key)).toBe(replacement);
      expect(
        planningFetch.mock.calls.filter(([, init]) => init?.method === "POST"),
      ).toHaveLength(1);
    },
  );
});

describe("Strategy goal command recovery", () => {
  afterEach(cleanup);
  beforeEach(() => {
    planningFetch.mockReset();
    setGeneration(1);
    setWorkspaceId("workspace-1");
    resetIdempotencyKey();
  });
  async function openGoal() {
    render(<Strategy path="/strategy" notify={vi.fn()} />);
    await waitFor(() =>
      expect(screen.getByRole("button", { name: "Change" })).toHaveProperty(
        "disabled",
        false,
      ),
    );
    fireEvent.click(screen.getByRole("button", { name: "Change" }));
    fireEvent.change(screen.getByRole("textbox", { name: "Goal" }), {
      target: { value: "My local goal" },
    });
  }
  it("reviews a current goal after conflict while preserving staged text", async () => {
    let reads = 0;
    const writes: RequestInit[] = [];
    planningFetch.mockImplementation((path: string, init?: RequestInit) => {
      if (path.endsWith("/objective") && init?.method === "PATCH") {
        writes.push(init);
        return writes.length === 1
          ? Promise.reject(
              Object.assign(
                new Error("The goal changed. Reload and try again."),
                { status: 409 },
              ),
            )
          : Promise.resolve({ text: "My local goal", version: 6 });
      }
      if (path.endsWith("/objective"))
        return Promise.resolve(
          ++reads === 1
            ? { text: "Original", version: 4 }
            : { text: "Other session goal", version: 5 },
        );
      return Promise.resolve({ items: [] });
    });
    await openGoal();
    fireEvent.click(screen.getByRole("button", { name: "Save goal" }));
    fireEvent.click(
      await screen.findByRole("button", { name: "Reload current goal" }),
    );
    await waitFor(() =>
      expect(
        within(
          screen.getByRole("region", { name: "Current workspace goal" }),
        ).getByText("Other session goal"),
      ).toBeTruthy(),
    );
    expect(screen.getByRole("textbox", { name: "Goal" })).toHaveProperty(
      "value",
      "My local goal",
    );
    fireEvent.click(screen.getByRole("button", { name: "Keep my goal" }));
    fireEvent.click(screen.getByRole("button", { name: "Save goal" }));
    await waitFor(() => expect(writes).toHaveLength(2));
    expect(JSON.parse(String(writes[1]?.body))).toEqual({
      text: "My local goal",
      expectedVersion: 5,
    });
    expect(writes[1]?.headers).not.toEqual(writes[0]?.headers);
  });
  it("retains the exact uncertain body and key while later edits survive replay", async () => {
    const writes: RequestInit[] = [];
    planningFetch.mockImplementation((path: string, init?: RequestInit) => {
      if (path.endsWith("/objective") && init?.method === "PATCH") {
        writes.push(init);
        return writes.length === 1
          ? Promise.reject(new Error("Lost reply"))
          : Promise.resolve({ text: "My local goal", version: 5 });
      }
      if (path.endsWith("/objective"))
        return Promise.resolve({
          text: writes.length ? "My local goal" : "Original",
          version: writes.length ? 5 : 4,
        });
      return Promise.resolve({ items: [] });
    });
    await openGoal();
    fireEvent.click(screen.getByRole("button", { name: "Save goal" }));
    await screen.findByRole("button", { name: "Retry exact goal save" });
    fireEvent.change(screen.getByRole("textbox", { name: "Goal" }), {
      target: { value: "Later edit" },
    });
    fireEvent.click(
      screen.getByRole("button", { name: "Retry exact goal save" }),
    );
    await waitFor(() => expect(writes).toHaveLength(2));
    expect(writes[1]?.body).toBe(writes[0]?.body);
    expect(writes[1]?.headers).toEqual(writes[0]?.headers);
    await waitFor(() =>
      expect(screen.getByRole("textbox", { name: "Goal" })).toHaveProperty(
        "value",
        "Later edit",
      ),
    );
  });
  it("serializes held writes and preserves text edited after dispatch", async () => {
    const held = deferred<{ text: string; version: number }>();
    const writes: RequestInit[] = [];
    planningFetch.mockImplementation((path: string, init?: RequestInit) => {
      if (path.endsWith("/objective") && init?.method === "PATCH") {
        writes.push(init);
        return held.promise;
      }
      if (path.endsWith("/objective"))
        return Promise.resolve({
          text: writes.length ? "My local goal" : "Original",
          version: writes.length ? 5 : 4,
        });
      return Promise.resolve({ items: [] });
    });
    await openGoal();
    fireEvent.click(screen.getByRole("button", { name: "Save goal" }));
    fireEvent.change(screen.getByRole("textbox", { name: "Goal" }), {
      target: { value: "Later edit" },
    });
    fireEvent.click(screen.getByRole("button", { name: "Save goal" }));
    expect(writes).toHaveLength(1);
    await act(async () => held.resolve({ text: "My local goal", version: 5 }));
    await waitFor(() =>
      expect(screen.getByRole("textbox", { name: "Goal" })).toHaveProperty(
        "value",
        "Later edit",
      ),
    );
  });
});
