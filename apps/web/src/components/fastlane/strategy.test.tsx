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
  const promise = new Promise<T>((complete) => {
    resolve = complete;
  });
  return { promise, resolve };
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
