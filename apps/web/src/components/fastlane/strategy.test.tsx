// @vitest-environment jsdom
import {
  act,
  fireEvent,
  render,
  screen,
  waitFor,
} from "@testing-library/react";
import { beforeEach, describe, expect, it, vi } from "vitest";
import { Strategy } from "./strategy";

const { planningFetch, isCurrent } = vi.hoisted(() => ({
  planningFetch: vi.fn(),
  isCurrent: (value: number) => value === 1,
}));

vi.mock("@/modules/planning/client/api", () => ({
  idempotencyKey: () => "goal-intent",
  usePlanningFetch: () => planningFetch,
  usePlanningWorkspace: () => ({ generation: 1, isCurrent }),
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
  beforeEach(() => {
    planningFetch.mockReset();
  });

  it("waits for the loaded objective version before allowing a goal write", async () => {
    const objective = deferred<{ text: string; version: number } | null>();
    const patchCalls: RequestInit[] = [];

    planningFetch.mockImplementation((path: string, init?: RequestInit) => {
      if (path === "/api/planning/objective" && !init?.method)
        return objective.promise;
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

    await act(async () => {
      objective.resolve({ text: "Previous goal", version: 4 });
      await objective.promise;
    });

    await waitFor(() => expect(changeButton).toHaveProperty("disabled", false));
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
});
