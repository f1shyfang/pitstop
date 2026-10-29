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
import { Strategy } from "./strategy";

const {
  planningFetch,
  isCurrent,
  getGeneration,
  setGeneration,
  getWorkspaceId,
  setWorkspaceId,
} = vi.hoisted(() => {
  let generation = 1;
  let workspaceId = "workspace-1";
  return {
    planningFetch: vi.fn(),
    isCurrent: (value: number) => value === generation,
    getGeneration: () => generation,
    getWorkspaceId: () => workspaceId,
    setGeneration: (value: number) => {
      generation = value;
    },
    setWorkspaceId: (value: string) => {
      workspaceId = value;
    },
  };
});

vi.mock("@/modules/planning/client/api", () => ({
  idempotencyKey: () => "goal-intent",
  usePlanningFetch: () => planningFetch,
  usePlanningWorkspace: () => ({
    generation: getGeneration(),
    workspaceId: getWorkspaceId(),
    isCurrent,
  }),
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

vi.mock("next/navigation", () => ({ useRouter: () => ({ push: vi.fn() }) }));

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
    planningFetch.mockReset();
    setGeneration(1);
    setWorkspaceId("workspace-1");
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
    expect(
      screen.getAllByRole("listitem").map((item) => item.textContent),
    ).toContain("Selected angle 1 (Not loaded yet)");
    expect(
      screen.getAllByRole("listitem").map((item) => item.textContent),
    ).toContain("Selected angle 3 (Not loaded yet)");

    fireEvent.click(
      screen.getByRole("button", { name: "Load more angle details" }),
    );
    await screen.findByText("Second: Second description", { exact: true });
    expect(angleReads).toHaveLength(2);
    const angleSummary = screen.getAllByText("Angles", { exact: true })[0]
      ?.nextElementSibling;
    expect(
      Array.from(angleSummary?.querySelectorAll("li") ?? []).map(
        (item) => item.textContent,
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
    expect(
      screen.getAllByRole("listitem").map((item) => item.textContent),
    ).toContain("Selected angle 2 (Details need retry)");

    fireEvent.click(
      screen.getByRole("button", { name: "Retry angle details" }),
    );
    await screen.findByText("Older: Older description", { exact: true });
    expect(angleReads).toHaveLength(3);
    expect(angleReads[1]?.searchParams.get("cursor")).toBe("retry+/cursor");
    expect(angleReads[2]?.searchParams.get("cursor")).toBe("retry+/cursor");
  });

  it("loads angle details from a non-draft campaign summary", async () => {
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
    await waitFor(() =>
      expect(
        screen.getAllByRole("listitem").map((item) => item.textContent),
      ).toContain("Selected angle 1 (Not loaded yet)"),
    );
    expect(screen.getByText("First", { exact: true })).toBeTruthy();
    expect(angleReads).toHaveLength(1);
    fireEvent.click(
      screen.getByRole("button", { name: "Load more angle details" }),
    );
    expect(await screen.findByText("Older", { exact: true })).toBeTruthy();
    expect(angleReads).toHaveLength(2);
    expect(screen.queryByText("Not set", { exact: true })).toBeNull();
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
    expect(
      screen.getAllByRole("listitem").map((item) => item.textContent),
    ).toContain("Selected angle 1 (Not loaded yet)");
    expect(
      screen.getAllByRole("listitem").map((item) => item.textContent),
    ).toContain("Selected angle 1 (Not loaded yet)");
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
});
