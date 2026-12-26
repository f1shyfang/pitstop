// @vitest-environment jsdom
import {
  act,
  cleanup,
  fireEvent,
  render,
  screen,
  waitFor,
} from "@testing-library/react";
import { useState } from "react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { GoalRecovery } from "./goal-recovery";

const fixture = vi.hoisted(() => ({
  fetch: vi.fn(),
  actor: "actor-a",
  session: "session-a",
  role: "owner",
  generation: 1,
  workspace: "workspace-a",
  status: "ready",
  saved: vi.fn(),
  notify: vi.fn(),
  keys: 0,
}));
vi.mock("@clerk/nextjs", () => ({
  useAuth: () => ({
    isLoaded: true,
    isSignedIn: true,
    sessionId: fixture.session,
  }),
}));
vi.mock("@/components/providers/workspace-provider", () => ({
  useWorkspace: () => {
    const snapshot = () => ({
      actor: { id: fixture.actor },
      generation: fixture.generation,
      status: fixture.status,
      selectedWorkspace: {
        id: fixture.workspace,
        role: fixture.role,
        joinedAt: "2026-01-01",
      },
    });
    return { ...snapshot(), current: snapshot };
  },
}));
vi.mock("@/lib/client/api-fetch", () => ({
  useWorkspaceApi: () => ({ request: async () => ({ fields: {} }) }),
}));
vi.mock("@/modules/planning/client/api", () => ({
  usePlanningFetch: () => fixture.fetch,
  idempotencyKey: () =>
    `00000000-0000-4000-8000-${String(++fixture.keys).padStart(12, "0")}`,
}));
function Harness({
  initial = { text: "Original", version: 4 },
}: {
  initial?: { text: string; version: number | null };
}) {
  const [open, setOpen] = useState(true);
  return (
    <>
      <button type="button" onClick={() => setOpen(true)}>
        Open goal
      </button>
      <GoalRecovery
        open={open}
        ready
        initial={initial}
        path="/strategy"
        onClose={() => setOpen(false)}
        onCurrent={fixture.saved}
        notify={fixture.notify}
      />
    </>
  );
}
function deferred<T>() {
  let resolve!: (v: T) => void;
  let reject!: (v: unknown) => void;
  const promise = new Promise<T>((yes, no) => {
    resolve = yes;
    reject = no;
  });
  return { promise, resolve, reject };
}
function change(text = "Mine") {
  fireEvent.change(screen.getByRole("textbox", { name: "Goal" }), {
    target: { value: text },
  });
}
function click(name: string) {
  fireEvent.click(screen.getByRole("button", { name }));
}
beforeEach(() => {
  Object.assign(fixture, {
    actor: "actor-a",
    session: "session-a",
    role: "owner",
    generation: 1,
    workspace: "workspace-a",
    status: "ready",
    keys: 0,
  });
  fixture.fetch.mockReset();
  fixture.saved.mockReset();
  fixture.notify.mockReset();
});
afterEach(() => {
  cleanup();
  vi.useRealTimers();
});
describe("Goal exact recovery and review", () => {
  it("retains an uncertain command through Escape and reopen, with later edited text", async () => {
    const held = deferred<unknown>();
    const calls: RequestInit[] = [];
    fixture.fetch.mockImplementation((_path: string, init?: RequestInit) => {
      if (init?.method) {
        calls.push(init);
        return calls.length === 1
          ? held.promise
          : Promise.resolve({ text: "Mine", version: 5 });
      }
      return Promise.resolve({ text: "Mine", version: 5 });
    });
    render(<Harness />);
    change();
    click("Save goal");
    change("Later");
    fireEvent.keyDown(document, { key: "Escape" });
    expect(screen.queryByRole("dialog")).toBeNull();
    await act(async () => held.reject(new Error("lost")));
    click("Open goal");
    expect(screen.getByRole("textbox", { name: "Goal" })).toHaveProperty(
      "value",
      "Later",
    );
    click("Retry exact goal save");
    await waitFor(() => expect(calls).toHaveLength(2));
    expect(calls[1]).toEqual(calls[0]);
    await screen.findByText("Goal save confirmed. Current goal checked.");
    expect(screen.getByRole("textbox", { name: "Goal" })).toHaveProperty(
      "value",
      "Later",
    );
  });
  it("keeps a conflict locked when reload fails and only deliberately reviews a fresh version", async () => {
    fixture.fetch
      .mockRejectedValueOnce(
        Object.assign(new Error("The goal changed. Reload and try again."), {
          status: 409,
        }),
      )
      .mockRejectedValueOnce(new Error("offline"))
      .mockResolvedValueOnce({ text: "Other", version: 6 });
    render(<Harness />);
    change();
    click("Save goal");
    await screen.findByText(/The goal changed/);
    click("Reload current goal");
    await screen.findByText(
      "Current goal could not load. Your text is retained.",
    );
    expect(screen.queryByRole("button", { name: "Keep my goal" })).toBeNull();
    expect(screen.getByRole("button", { name: "Save goal" })).toHaveProperty(
      "disabled",
      true,
    );
    click("Reload current goal");
    await screen.findByText("Other");
    click("Keep my goal");
    expect(screen.getByRole("textbox", { name: "Goal" })).toHaveProperty(
      "value",
      "Mine",
    );
    expect(fixture.fetch).toHaveBeenCalledTimes(3);
  });
  it.each([null, { text: "Original", version: 4 }])(
    "rejects the conflicted goal itself on reload (%j)",
    async (initial) => {
      fixture.fetch
        .mockRejectedValueOnce(
          Object.assign(new Error("The goal changed. Reload and try again."), {
            status: 409,
          }),
        )
        .mockResolvedValueOnce(initial)
        .mockResolvedValueOnce({
          text: "New goal",
          version: (initial?.version ?? 0) + 1,
        });
      render(<Harness initial={initial ?? { text: "", version: null }} />);
      change();
      click("Save goal");
      await screen.findByText(/The goal changed/);
      click("Reload current goal");
      await screen.findByText(/Current goal could not load/);
      expect(fixture.saved).not.toHaveBeenCalled();
      expect(
        screen.queryByRole("button", { name: "Use current goal" }),
      ).toBeNull();
      expect(screen.getByRole("button", { name: "Save goal" })).toHaveProperty(
        "disabled",
        true,
      );
      click("Reload current goal");
      await screen.findByText("New goal");
      click("Keep my goal");
      expect(screen.getByRole("textbox", { name: "Goal" })).toHaveProperty(
        "value",
        "Mine",
      );
      expect(screen.getByRole("button", { name: "Save goal" })).toHaveProperty(
        "disabled",
        false,
      );
    },
  );
  it("checks an acknowledged receipt with GET only after a failed or older readback", async () => {
    fixture.fetch
      .mockResolvedValueOnce({ text: "Mine", version: 5 })
      .mockResolvedValueOnce({ text: "Original", version: 4 })
      .mockResolvedValueOnce({ text: "Newer", version: 7 });
    render(<Harness />);
    change();
    click("Save goal");
    await screen.findByText(
      "Current goal could not load. Your text is retained.",
    );
    expect(screen.getByRole("button", { name: "Save goal" })).toHaveProperty(
      "disabled",
      true,
    );
    click("Check saved goal");
    await screen.findByText("Newer");
    expect(
      fixture.fetch.mock.calls.filter((c) => c[1]?.method === "PATCH"),
    ).toHaveLength(1);
    expect(fixture.notify).not.toHaveBeenCalled();
    expect(screen.getByRole("textbox", { name: "Goal" })).toHaveProperty(
      "value",
      "Mine",
    );
  });
  it.each(["actor", "session", "workspace", "role", "generation"] as const)(
    "discards late completions after %s departure and return",
    async (field) => {
      const held = deferred<unknown>();
      fixture.fetch.mockReturnValue(held.promise);
      const view = render(<Harness />);
      change();
      click("Save goal");
      const original = fixture[field];
      Object.assign(fixture, { [field]: field === "generation" ? 2 : "other" });
      view.rerender(<Harness />);
      Object.assign(fixture, { [field]: original });
      view.rerender(<Harness />);
      await act(async () => held.resolve({ text: "Mine", version: 5 }));
      expect(fixture.saved).not.toHaveBeenCalled();
      expect(fixture.notify).not.toHaveBeenCalled();
      expect(fixture.fetch).toHaveBeenCalledTimes(1);
      expect(screen.getByRole("textbox", { name: "Goal" })).toHaveProperty(
        "value",
        "Original",
      );
    },
  );
  it.each([
    null,
    { text: "Wrong", version: 5 },
    { text: "Mine", version: 5, workspace_id: "workspace-b" },
    { text: "Mine", version: 4 },
    { text: "Mine", version: 6 },
    { text: "Mine", version: 1.5 },
  ])("keeps an unusable receipt uncertain %j", async (receipt) => {
    fixture.fetch.mockResolvedValue(receipt);
    render(<Harness />);
    change();
    click("Save goal");
    await screen.findByRole("button", { name: "Retry exact goal save" });
    await screen.findByText(
      "Goal save is unconfirmed. Retry the exact save to check its outcome.",
    );
    expect(fixture.saved).not.toHaveBeenCalled();
    expect(screen.getByRole("button", { name: "Save goal" })).toHaveProperty(
      "disabled",
      true,
    );
  });
  it("retains an inconclusive 409 exact retry and normalizes submitted whitespace", async () => {
    fixture.fetch.mockRejectedValue(
      Object.assign(new Error("The earlier save is still being reconciled."), {
        status: 409,
      }),
    );
    render(<Harness />);
    change("  Mine  ");
    click("Save goal");
    await screen.findByText(/Goal save is unconfirmed/);
    click("Retry exact goal save");
    await waitFor(() => expect(fixture.fetch).toHaveBeenCalledTimes(2));
    expect(fixture.fetch.mock.calls[0]?.[1]).toEqual(
      fixture.fetch.mock.calls[1]?.[1],
    );
    expect(JSON.parse(fixture.fetch.mock.calls[0]?.[1].body).text).toBe("Mine");
  });
  it("checks the retry time at the actual click without silently allocating another key", async () => {
    fixture.fetch.mockRejectedValue(new Error("lost"));
    render(<Harness />);
    change();
    click("Save goal");
    await screen.findByText(/Goal save is unconfirmed/);
    vi.spyOn(Date, "now").mockReturnValue(Date.now() + 24 * 60 * 60 * 1000);
    click("Retry exact goal save");
    expect(fixture.fetch).toHaveBeenCalledTimes(1);
    expect(screen.getByRole("alert").textContent).toContain(
      "retry window has ended",
    );
    vi.restoreAllMocks();
  });
});

describe("Goal readback boundaries", () => {
  it.each([
    { text: "Contradiction", version: 5 },
    { text: "Mine", version: 5, workspace_id: "workspace-b" },
  ])(
    "checks the acknowledged revision again without replaying a write after %j",
    async (badRead) => {
      fixture.fetch
        .mockResolvedValueOnce({ text: "Mine", version: 5 })
        .mockResolvedValueOnce(badRead)
        .mockResolvedValueOnce({ text: "Mine", version: 5 });
      render(<Harness />);
      change();
      click("Save goal");
      await screen.findByText(
        "Current goal could not load. Your text is retained.",
      );
      expect(fixture.notify).not.toHaveBeenCalled();
      expect(fixture.saved).not.toHaveBeenCalled();
      click("Check saved goal");
      await waitFor(() =>
        expect(fixture.notify).toHaveBeenCalledWith("Goal saved."),
      );
      expect(
        fixture.fetch.mock.calls.filter((call) => call[1]?.method === "PATCH"),
      ).toHaveLength(1);
    },
  );
  it("refuses a lower revision after an explicitly observed newer conflict read", async () => {
    fixture.fetch
      .mockRejectedValueOnce(
        Object.assign(new Error("The goal changed. Reload and try again."), {
          status: 409,
        }),
      )
      .mockResolvedValueOnce({ text: "Version six", version: 6 })
      .mockResolvedValueOnce({ text: "Older five", version: 5 });
    render(<Harness />);
    change();
    click("Save goal");
    await screen.findByRole("button", { name: "Reload current goal" });
    click("Reload current goal");
    await screen.findByText("Version six");
    click("Reload current goal");
    await screen.findByText(
      "Current goal could not load. Your text is retained.",
    );
    expect(screen.queryByRole("button", { name: "Keep my goal" })).toBeNull();
    expect(fixture.saved).toHaveBeenCalledTimes(1);
  });
  it("allows corrected text after a definite validation refusal without replaying the refused command", async () => {
    fixture.fetch
      .mockRejectedValueOnce(
        Object.assign(new Error("Goal must be text"), { status: 422 }),
      )
      .mockResolvedValueOnce({ text: "Corrected", version: 5 })
      .mockResolvedValueOnce({ text: "Corrected", version: 5 });
    render(<Harness />);
    change();
    click("Save goal");
    await screen.findByText(
      "Goal save was refused. Review your text before saving again.",
    );
    change("Corrected");
    click("Save goal");
    await waitFor(() =>
      expect(fixture.notify).toHaveBeenCalledWith("Goal saved."),
    );
    const calls = fixture.fetch.mock.calls.filter(
      (call) => call[1]?.method === "PATCH",
    );
    expect(calls).toHaveLength(2);
    expect(calls[0]?.[1].headers).not.toEqual(calls[1]?.[1].headers);
  });
  it("preserves later text when the first workspace goal is created and saves it with the acknowledged version", async () => {
    const held = deferred<unknown>();
    fixture.fetch
      .mockReturnValueOnce(held.promise)
      .mockResolvedValueOnce({ text: "Mine", version: 1 })
      .mockResolvedValueOnce({ text: "Later", version: 2 })
      .mockResolvedValueOnce({ text: "Later", version: 2 });
    render(
      <GoalRecovery
        open
        ready
        initial={{ text: "", version: null }}
        path="/strategy"
        onClose={vi.fn()}
        onCurrent={fixture.saved}
        notify={fixture.notify}
      />,
    );
    change();
    click("Save goal");
    change("Later");
    await act(async () => held.resolve({ text: "Mine", version: 1 }));
    await screen.findByText("Goal save confirmed. Current goal checked.");
    click("Save goal");
    await waitFor(() =>
      expect(fixture.notify).toHaveBeenCalledWith("Goal saved."),
    );
    const calls = fixture.fetch.mock.calls.filter(
      (call) => call[1]?.method === "PATCH",
    );
    expect(JSON.parse(calls[0]?.[1].body)).toEqual({
      text: "Mine",
      expectedVersion: null,
    });
    expect(JSON.parse(calls[1]?.[1].body)).toEqual({
      text: "Later",
      expectedVersion: 1,
    });
    expect(calls[0]?.[1].headers).not.toEqual(calls[1]?.[1].headers);
  });
});

it("requires an explicit decision and a current read after an expired uncertain write before a separate save", async () => {
  const start = Date.now();
  const clock = vi.spyOn(Date, "now").mockReturnValue(start);
  try {
    fixture.fetch
      .mockRejectedValueOnce(new TypeError("lost"))
      .mockResolvedValueOnce({ text: "Another edit", version: 6 })
      .mockResolvedValueOnce({ text: "Another edit", version: 6 })
      .mockResolvedValueOnce({ text: "New draft", version: 7 })
      .mockResolvedValueOnce({ text: "New draft", version: 7 });
    render(<Harness />);
    change();
    click("Save goal");
    await screen.findByText(/Goal save is unconfirmed/);
    change("New draft");
    click("Read current goal");
    await screen.findByText("Another edit");
    expect(
      screen.queryByRole("button", { name: "Set aside expired save" }),
    ).toBeNull();
    clock.mockReturnValue(start + 23 * 60 * 60 * 1000);
    click("Retry exact goal save");
    expect(screen.getByRole("alert").textContent).toContain(
      "retry window has ended",
    );
    expect(
      screen.queryByRole("button", { name: "Set aside expired save" }),
    ).toBeNull();
    expect(fixture.fetch).toHaveBeenCalledTimes(2);
    click("Read current goal");
    const release = await screen.findByRole("button", {
      name: "Set aside expired save",
    });
    expect(screen.getByRole("button", { name: "Save goal" })).toHaveProperty(
      "disabled",
      true,
    );
    fireEvent.click(release);
    expect(fixture.fetch).toHaveBeenCalledTimes(3);
    expect(fixture.notify).not.toHaveBeenCalled();
    expect(screen.getByRole("textbox", { name: "Goal" })).toHaveProperty(
      "value",
      "New draft",
    );
    expect(
      screen.queryByRole("button", { name: "Retry exact goal save" }),
    ).toBeNull();
    expect(screen.getByRole("button", { name: "Save goal" })).toHaveProperty(
      "disabled",
      true,
    );
    click("Keep my goal");
    click("Save goal");
    await waitFor(() =>
      expect(fixture.notify).toHaveBeenCalledWith("Goal saved."),
    );
    const init = fixture.fetch.mock.calls[3]?.[1];
    expect(init.headers).not.toEqual(fixture.fetch.mock.calls[0]?.[1].headers);
    expect(JSON.parse(init.body)).toEqual({
      text: "New draft",
      expectedVersion: 6,
    });
  } finally {
    clock.mockRestore();
  }
});
