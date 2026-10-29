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

const { planningFetch, isCurrent, getGeneration, setGeneration } = vi.hoisted(
  () => {
    let generation = 1;
    return {
      planningFetch: vi.fn(),
      isCurrent: (value: number) => value === generation,
      getGeneration: () => generation,
      setGeneration: (value: number) => {
        generation = value;
      },
    };
  },
);

vi.mock("@/modules/planning/client/api", () => ({
  idempotencyKey: () => "goal-intent",
  usePlanningFetch: () => planningFetch,
  usePlanningWorkspace: () => ({ generation: getGeneration(), isCurrent }),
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
    await act(async () => {
      createAudience.resolve(created);
      await createAudience.promise;
    });
    await act(async () => {
      staleAudiencePage.resolve({ items: [] });
      await staleAudiencePage.promise;
    });

    const audienceCount = await screen.findByRole("button", {
      name: "1 audiences",
    });
    fireEvent.click(audienceCount);
    expect(
      await screen.findByRole("dialog", { name: "Your audiences" }),
    ).toBeTruthy();
    expect(screen.getByText(created.label, { exact: true })).toBeTruthy();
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
    await act(async () => {
      createAudience.resolve(created);
      await createAudience.promise;
    });
    await act(async () => {
      staleAudiencePage.reject(new Error("Stale audience read failed."));
      await Promise.resolve();
    });

    const audienceCount = await screen.findByRole("button", {
      name: "1 audiences",
    });
    fireEvent.click(audienceCount);
    expect(
      await screen.findByRole("dialog", { name: "Your audiences" }),
    ).toBeTruthy();
    expect(screen.getByText(created.label, { exact: true })).toBeTruthy();
    expect(screen.queryByRole("alert")).toBeNull();
  });
});
