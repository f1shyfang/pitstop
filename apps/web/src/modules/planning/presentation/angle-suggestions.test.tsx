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
import { AngleSuggestions } from "./angle-suggestions";

const h = vi.hoisted(() => ({
  request: vi.fn(),
  workspace: {
    status: "ready",
    actor: { id: "actor-a" },
    selectedWorkspace: { id: "workspace-a", role: "owner" },
    generation: 1,
  },
  auth: { isLoaded: true, isSignedIn: true, sessionId: "session-a" },
}));
vi.mock("@clerk/nextjs", () => ({ useAuth: () => h.auth }));
vi.mock("@/components/providers/workspace-provider", () => ({
  useWorkspace: () => ({ ...h.workspace, current: () => h.workspace }),
}));
vi.mock("../client/api", () => ({ usePlanningFetch: () => h.request }));
const audienceId = "10000000-0000-4000-8000-000000000001",
  requestId = "10000000-0000-4000-8000-000000000002",
  resultId = "10000000-0000-4000-8000-000000000003";
const status = (overrides = {}) => ({
  id: requestId,
  kind: "angle_suggestion",
  audienceId,
  state: "unavailable",
  version: 1,
  attempt: 0,
  errorCode: "BILLING_UNAVAILABLE",
  resultId: null,
  canRetry: false,
  canCancel: false,
  createdAt: "2026-12-17T00:00:00Z",
  ...overrides,
});
const result = (accepted: number[] = []) => ({
  id: resultId,
  requestId,
  audienceId,
  adapterId: "controlled-adapter",
  modelId: "controlled-model",
  suggestions: Array.from({ length: 5 }, (_, index) => ({
    index,
    name: `Verified angle ${index}`,
    description: `Verified description ${index}`,
    acceptedAngle: accepted.includes(index)
      ? {
          id: `20000000-0000-4000-8000-${String(index + 1).padStart(12, "0")}`,
          name: `Edited accepted ${index}`,
          description: `Current accepted description ${index}`,
          version: 2,
          active: true,
          provenance: "provider",
        }
      : null,
  })),
});
const click = (name: string) =>
  fireEvent.click(screen.getByRole("button", { name }));
const props = () => ({
  campaignId: "campaign-a",
  audienceId,
  disabled: false,
  onAccepted: vi.fn(),
});
beforeEach(() => {
  sessionStorage.clear();
  h.request.mockReset();
  h.workspace = {
    status: "ready",
    actor: { id: "actor-a" },
    selectedWorkspace: { id: "workspace-a", role: "owner" },
    generation: 1,
  };
  h.auth = { isLoaded: true, isSignedIn: true, sessionId: "session-a" };
  h.request.mockImplementation(async (path, init) =>
    init?.method
      ? status()
      : path.includes("angle-suggestions?")
        ? { items: [] }
        : status(),
  );
});
afterEach(() => {
  cleanup();
  vi.restoreAllMocks();
  vi.useRealTimers();
});
it("persists an honest unavailable request without campaign writes, fake results or funding promises", async () => {
  render(<AngleSuggestions {...props()} />);
  await screen.findByText(/No saved angle requests/);
  click("Suggest 5 angles");
  await screen.findByText(/Funding is unavailable/);
  const writes = h.request.mock.calls.filter(([, init]) => init?.method);
  expect(writes).toHaveLength(1);
  expect(writes[0][0]).toBe("/api/planning/angle-suggestions");
  expect(JSON.parse(writes[0][1].body)).toEqual({ audienceId });
  expect(screen.queryByRole("checkbox")).toBeNull();
});
it("recovers a lost response after remount only through deliberate exact retry", async () => {
  let calls = 0;
  h.request.mockImplementation(async (_path, init) => {
    if (init?.method) {
      if (++calls === 1) throw TypeError("Lost reply");
      return status();
    }
    return { items: [] };
  });
  const p = props();
  const view = render(<AngleSuggestions {...p} />);
  await screen.findByText(/No saved angle requests/);
  click("Suggest 5 angles");
  await screen.findByText(/outcome is uncertain/i);
  const first = h.request.mock.calls.find(([, init]) => init?.method);
  view.unmount();
  render(<AngleSuggestions {...p} />);
  await screen.findByRole("button", { name: "Review saved command" });
  expect(calls).toBe(1);
  click("Review saved command");
  click("Retry exact command");
  await screen.findByText(/Funding is unavailable/);
  expect(h.request.mock.calls.filter(([, init]) => init?.method)[1]).toEqual(
    first,
  );
});
it("accepts only deliberate indices, reads the exact result after ACK and exposes current accepted rows without selecting a campaign", async () => {
  let accepted: number[] = [];
  h.request.mockImplementation(async (path, init) => {
    if (path.endsWith("/accept")) {
      accepted = JSON.parse(init.body).indices;
      return {
        resultId,
        audienceId,
        angleIds: accepted.map(
          (i) => result(accepted).suggestions[i].acceptedAngle?.id,
        ),
      };
    }
    if (path.includes("suggestion-results/")) return result(accepted);
    if (path.includes("requests/"))
      return status({ state: "succeeded", resultId });
    return { items: [status({ state: "succeeded", resultId })] };
  });
  const p = props();
  render(<AngleSuggestions {...p} />);
  fireEvent.click(
    await screen.findByRole("button", { name: "Open angle request" }),
  );
  fireEvent.click(
    await screen.findByRole("button", { name: "Read verified suggestions" }),
  );
  await screen.findByText("controlled-adapter · controlled-model");
  fireEvent.click(screen.getByLabelText("Accept suggestion 1"));
  fireEvent.click(screen.getByLabelText("Accept suggestion 3"));
  click("Accept selected angles");
  await waitFor(() => expect(p.onAccepted).toHaveBeenCalledOnce());
  expect(
    p.onAccepted.mock.calls[0][0].map((item: { name: string }) => item.name),
  ).toEqual(["Edited accepted 0", "Edited accepted 2"]);
  expect(
    JSON.parse(
      h.request.mock.calls.find(([path]) => path.endsWith("/accept"))?.[1].body,
    ).indices,
  ).toEqual([0, 2]);
});

it("keeps unknown outcomes blocked and uses only the explicitly available cancellation command", async () => {
  let requested = false;
  h.request.mockImplementation(async (path, init) => {
    if (init?.method) {
      requested = true;
      return status({ state: "cancelled", errorCode: null, version: 2 });
    }
    if (path.includes("requests/"))
      return status({
        state: requested ? "cancelled" : "pending",
        version: requested ? 2 : 1,
        errorCode: null,
        canCancel: !requested,
      });
    return {
      items: [
        status({
          state: "pending",
          errorCode: null,
          canCancel: true,
        }),
      ],
    };
  });
  render(<AngleSuggestions {...props()} />);
  fireEvent.click(
    await screen.findByRole("button", { name: "Open angle request" }),
  );
  await screen.findByRole("button", { name: "Request angle cancellation" });
  expect(
    screen.getByRole("button", { name: "Suggest 5 angles" }),
  ).toHaveProperty("disabled", true);
  expect(screen.queryByText("OUTCOME_UNKNOWN")).toBeNull();
  click("Request angle cancellation");
  await screen.findByText("Cancellation was verified.");
  expect(screen.getByText("Angle request was cancelled.")).toBeTruthy();
  const writes = h.request.mock.calls.filter(([, init]) => init?.method);
  expect(writes).toHaveLength(1);
  expect(writes[0][0]).toBe(`/api/planning/requests/${requestId}/cancel`);
  expect(writes[0][1].body).toBe("{}");
});
it.each([
  "actor",
  "workspace",
  "generation",
  "session",
  "campaign",
  "audience",
])("ignores a held command completion after %s replacement", async (change) => {
  let finish!: (value: unknown) => void;
  h.request.mockImplementation(async (_path, init) =>
    init?.method
      ? new Promise((yes) => {
          finish = yes;
        })
      : { items: [] },
  );
  const p = props(),
    view = render(<AngleSuggestions {...p} />);
  await screen.findByText(/No saved angle requests/);
  click("Suggest 5 angles");
  h.workspace = {
    ...h.workspace,
    actor: { ...h.workspace.actor },
    selectedWorkspace: { ...h.workspace.selectedWorkspace },
  };
  if (change === "actor") h.workspace.actor.id = "actor-b";
  if (change === "workspace") h.workspace.selectedWorkspace.id = "workspace-b";
  if (change === "generation") h.workspace.generation++;
  if (change === "session") h.auth = { ...h.auth, sessionId: "session-b" };
  view.rerender(
    <AngleSuggestions
      {...p}
      campaignId={change === "campaign" ? "campaign-b" : p.campaignId}
      audienceId={
        change === "audience"
          ? "10000000-0000-4000-8000-000000000099"
          : p.audienceId
      }
    />,
  );
  await act(async () => finish(status()));
  expect(screen.queryByText(/Funding is unavailable/)).toBeNull();
  expect(p.onAccepted).not.toHaveBeenCalled();
  expect(h.request.mock.calls.filter(([, init]) => init?.method)).toHaveLength(
    1,
  );
});
it("keeps memory-only exact retries usable when storage is unavailable", async () => {
  vi.spyOn(Storage.prototype, "getItem").mockImplementation(() => {
    throw Error("denied");
  });
  let count = 0;
  h.request.mockImplementation(async (_path, init) => {
    if (init?.method) {
      if (++count === 1) throw TypeError("lost");
      return status();
    }
    return { items: [] };
  });
  render(<AngleSuggestions {...props()} />);
  await screen.findByText(/Reload recovery is unavailable/);
  await screen.findByText(/No saved angle requests/);
  click("Suggest 5 angles");
  await screen.findByText(/outcome is uncertain/);
  click("Retry exact command");
  await screen.findByText(/Funding is unavailable/);
  const writes = h.request.mock.calls.filter(([, init]) => init?.method);
  expect(writes[1]).toEqual(writes[0]);
});
it("blocks malformed recovery without overwriting it or dispatching and requires explicit review", async () => {
  const view = render(<AngleSuggestions {...props()} />);
  await screen.findByText(/No saved angle requests/);
  click("Suggest 5 angles");
  await screen.findByText(/Funding is unavailable/);
  const key =
    Object.keys(sessionStorage)[0] ??
    `planning.angle-command.v1:${JSON.stringify(["actor-a", "workspace-a", "owner", "session-a", "campaign-a", audienceId, true])}`;
  sessionStorage.setItem(key, "{broken");
  view.unmount();
  render(<AngleSuggestions {...props()} />);
  await screen.findByText(/could not be verified/);
  expect(
    screen.getByRole("button", { name: "Suggest 5 angles" }),
  ).toHaveProperty("disabled", true);
  expect(sessionStorage.getItem(key)).toBe("{broken");
  expect(h.request.mock.calls.filter(([, init]) => init?.method)).toHaveLength(
    1,
  );
});
it("never reuses an uncertain command after its 24-hour window without fresh reads and deliberate retirement", async () => {
  h.request.mockImplementation(async (_path, init) => {
    if (init?.method) throw TypeError("lost");
    return { items: [] };
  });
  render(<AngleSuggestions {...props()} />);
  await screen.findByText(/No saved angle requests/);
  click("Suggest 5 angles");
  await screen.findByText(/outcome is uncertain/);
  vi.spyOn(Date, "now").mockReturnValue(Date.now() + 24 * 60 * 60 * 1000 + 1);
  click("Retry exact command");
  await screen.findByText(/24-hour exact retry window ended/);
  expect(h.request.mock.calls.filter(([, init]) => init?.method)).toHaveLength(
    1,
  );
  expect(
    screen.getByRole("button", {
      name: "Retire expired command after reviewing current reads",
    }),
  ).toHaveProperty("disabled", true);
  click("Refresh angle request history");
  await waitFor(() =>
    expect(
      screen.getByRole("button", {
        name: "Retire expired command after reviewing current reads",
      }),
    ).toHaveProperty("disabled", false),
  );
  click("Retire expired command after reviewing current reads");
  expect(h.request.mock.calls.filter(([, init]) => init?.method)).toHaveLength(
    1,
  );
});

it("recovers a lost committed acceptance after remount through its exact request and result without another POST", async () => {
  let accepted = false;
  h.request.mockImplementation(async (path) => {
    if (path.endsWith("/accept")) {
      accepted = true;
      throw TypeError("Lost committed acceptance");
    }
    if (path.includes("requests/"))
      return status({ state: "succeeded", resultId });
    if (path.includes("suggestion-results/"))
      return result(accepted ? [2] : []);
    return { items: [status({ state: "succeeded", resultId })] };
  });
  const p = props(),
    view = render(<AngleSuggestions {...p} />);
  fireEvent.click(
    await screen.findByRole("button", { name: "Open angle request" }),
  );
  fireEvent.click(
    await screen.findByRole("button", { name: "Read verified suggestions" }),
  );
  fireEvent.click(await screen.findByLabelText("Accept suggestion 3"));
  click("Accept selected angles");
  await screen.findByText(/outcome is uncertain/);
  expect(p.onAccepted).not.toHaveBeenCalled();
  expect(JSON.stringify({ ...sessionStorage })).not.toContain(
    "Verified description",
  );
  view.unmount();
  render(<AngleSuggestions {...p} />);
  click(
    await screen
      .findByRole("button", { name: "Review saved command" })
      .then((button) => {
        fireEvent.click(button);
        return "Check saved acceptance";
      }),
  );
  await waitFor(() => expect(p.onAccepted).toHaveBeenCalledOnce());
  expect(h.request.mock.calls.filter(([, init]) => init?.method)).toHaveLength(
    1,
  );
});
it("waits for authoritative accepted-row readback and fences it after campaign replacement", async () => {
  let committed = false,
    finish!: (value: unknown) => void;
  h.request.mockImplementation(async (path) => {
    if (path.endsWith("/accept")) {
      committed = true;
      return {
        resultId,
        audienceId,
        angleIds: [result([0]).suggestions[0].acceptedAngle?.id],
      };
    }
    if (path.includes("requests/"))
      return status({ state: "succeeded", resultId });
    if (path.includes("suggestion-results/"))
      return committed
        ? new Promise((yes) => {
            finish = yes;
          })
        : result();
    return { items: [status({ state: "succeeded", resultId })] };
  });
  const p = props(),
    view = render(<AngleSuggestions {...p} />);
  fireEvent.click(
    await screen.findByRole("button", { name: "Open angle request" }),
  );
  fireEvent.click(
    await screen.findByRole("button", { name: "Read verified suggestions" }),
  );
  fireEvent.click(await screen.findByLabelText("Accept suggestion 1"));
  click("Accept selected angles");
  await waitFor(() => expect(committed).toBe(true));
  await waitFor(() => expect(finish).toBeTypeOf("function"));
  expect(p.onAccepted).not.toHaveBeenCalled();
  view.rerender(<AngleSuggestions {...p} campaignId="other-campaign" />);
  await act(async () => finish(result([0])));
  expect(p.onAccepted).not.toHaveBeenCalled();
  expect(screen.queryByText(/Current name Edited accepted/)).toBeNull();
});
it("rejects unverified result cardinality or identity without offering acceptance", async () => {
  h.request.mockImplementation(async (path) =>
    path.includes("requests/")
      ? status({ state: "succeeded", resultId })
      : path.includes("suggestion-results/")
        ? { ...result(), suggestions: result().suggestions.slice(0, 4) }
        : { items: [status({ state: "succeeded", resultId })] },
  );
  render(<AngleSuggestions {...props()} />);
  fireEvent.click(
    await screen.findByRole("button", { name: "Open angle request" }),
  );
  fireEvent.click(
    await screen.findByRole("button", { name: "Read verified suggestions" }),
  );
  await screen.findByText(/Suggestions could not be verified/);
  expect(screen.queryByRole("checkbox")).toBeNull();
  expect(h.request.mock.calls.some(([, init]) => init?.method)).toBe(false);
});
it("does not remove a newer recovery marker when an older command completes", async () => {
  let finish!: (value: unknown) => void;
  h.request.mockImplementation(async (_path, init) =>
    init?.method
      ? new Promise((yes) => {
          finish = yes;
        })
      : { items: [] },
  );
  render(<AngleSuggestions {...props()} />);
  await screen.findByText(/No saved angle requests/);
  click("Suggest 5 angles");
  const key = Object.keys(sessionStorage)[0];
  const old = JSON.parse(sessionStorage.getItem(key) ?? "null");
  const newer = JSON.stringify({ ...old, key: crypto.randomUUID() });
  sessionStorage.setItem(key, newer);
  await act(async () => finish(status()));
  expect(sessionStorage.getItem(key)).toBe(newer);
  expect(
    screen.getByRole("button", { name: "Suggest 5 angles" }),
  ).toHaveProperty("disabled", true);
  expect(h.request.mock.calls.filter(([, init]) => init?.method)).toHaveLength(
    1,
  );
});

it("does not offer mismatched acceptance proof as current angles", async () => {
  let accepted = false;
  h.request.mockImplementation(async (path) => {
    if (path.endsWith("/accept")) {
      accepted = true;
      return {
        resultId,
        audienceId,
        angleIds: ["90000000-0000-4000-8000-000000000001"],
      };
    }
    if (path.includes("requests/"))
      return status({ state: "succeeded", resultId });
    if (path.includes("suggestion-results/"))
      return result(accepted ? [0] : []);
    return { items: [status({ state: "succeeded", resultId })] };
  });
  const p = props();
  render(<AngleSuggestions {...p} />);
  fireEvent.click(
    await screen.findByRole("button", { name: "Open angle request" }),
  );
  fireEvent.click(
    await screen.findByRole("button", { name: "Read verified suggestions" }),
  );
  fireEvent.click(await screen.findByLabelText("Accept suggestion 1"));
  click("Accept selected angles");
  await screen.findByText(/outcome is uncertain/);
  expect(p.onAccepted).not.toHaveBeenCalled();
  expect(
    screen.queryByRole("button", {
      name: "Refresh accepted angles in the angle list",
    }),
  ).toBeNull();
});
it("keeps previously archived accepted suggestions read-only and preserves their real provenance", async () => {
  const value = result([0]);
  const acceptedAngle = value.suggestions[0].acceptedAngle;
  if (!acceptedAngle) throw Error("Controlled accepted row missing");
  value.suggestions[0].acceptedAngle = {
    ...acceptedAngle,
    active: false,
    provenance: "manual",
  };
  h.request.mockImplementation(async (path) =>
    path.includes("requests/")
      ? status({ state: "succeeded", resultId })
      : path.includes("suggestion-results/")
        ? value
        : { items: [status({ state: "succeeded", resultId })] },
  );
  const p = props();
  render(<AngleSuggestions {...p} />);
  fireEvent.click(
    await screen.findByRole("button", { name: "Open angle request" }),
  );
  fireEvent.click(
    await screen.findByRole("button", { name: "Read verified suggestions" }),
  );
  await screen.findByText(/Previously accepted · Archived/);
  expect(screen.queryByLabelText("Accept suggestion 1")).toBeNull();
  click("Refresh accepted angles in the angle list");
  await waitFor(() => expect(p.onAccepted).toHaveBeenCalledOnce());
  expect(p.onAccepted.mock.calls[0][0][0]).toMatchObject({
    active: false,
    provenance: "manual",
  });
  expect(h.request.mock.calls.some(([, init]) => init?.method)).toBe(false);
});

it("labels succeeded requests without verified result evidence as incomplete in history and detail", async () => {
  h.request.mockResolvedValue({
    items: [status({ state: "succeeded", resultId: null, errorCode: null })],
  });
  render(<AngleSuggestions {...props()} />);
  await screen.findByRole("button", { name: "Open angle request" });
  expect(
    screen.queryByText("Five suggestions are ready for review."),
  ).toBeNull();
  expect(screen.getByText(/result evidence is incomplete/i)).toBeTruthy();
  h.request.mockResolvedValue(
    status({ state: "succeeded", resultId: null, errorCode: null }),
  );
  click("Open angle request");
  await screen.findByRole("region", { name: "Current angle request" });
  expect(
    screen.queryByText("Five suggestions are ready for review."),
  ).toBeNull();
  expect(
    screen.queryByRole("button", { name: "Read verified suggestions" }),
  ).toBeNull();
});
it("reconciles cancellation conflict after concurrent claim and deliberately retires the impossible cancel", async () => {
  let claimed = false;
  h.request.mockImplementation(async (path, init) => {
    if (init?.method) {
      claimed = true;
      throw Object.assign(Error("claimed"), { status: 409 });
    }
    const value = status({
      state: claimed ? "running" : "pending",
      version: claimed ? 2 : 1,
      errorCode: null,
      canCancel: !claimed,
    });
    return path.includes("requests/") ? value : { items: [value] };
  });
  render(<AngleSuggestions {...props()} />);
  fireEvent.click(
    await screen.findByRole("button", { name: "Open angle request" }),
  );
  fireEvent.click(
    await screen.findByRole("button", { name: "Request angle cancellation" }),
  );
  await screen.findByRole("button", {
    name: "Retire saved cancellation after review",
  });
  expect(screen.getByText("Angle request is running.")).toBeTruthy();
  expect(screen.queryByText("Angle request was cancelled.")).toBeNull();
  click("Retire saved cancellation after review");
  expect(
    screen.queryByRole("button", { name: "Retry exact command" }),
  ).toBeNull();
  expect(h.request.mock.calls.filter(([, init]) => init?.method)).toHaveLength(
    1,
  );
});
it("reviews an immutable result after acceptance conflict before a deliberately fresh acceptance", async () => {
  let writes = 0;
  h.request.mockImplementation(async (path) => {
    if (path.endsWith("/accept")) {
      if (++writes === 1)
        throw Object.assign(Error("name collision"), { status: 409 });
      return {
        resultId,
        audienceId,
        angleIds: [result([0]).suggestions[0].acceptedAngle?.id],
      };
    }
    if (path.includes("requests/"))
      return status({ state: "succeeded", resultId });
    if (path.includes("suggestion-results/"))
      return result(writes > 1 ? [0] : []);
    return { items: [status({ state: "succeeded", resultId })] };
  });
  const p = props();
  render(<AngleSuggestions {...p} />);
  fireEvent.click(
    await screen.findByRole("button", { name: "Open angle request" }),
  );
  fireEvent.click(
    await screen.findByRole("button", { name: "Read verified suggestions" }),
  );
  fireEvent.click(await screen.findByLabelText("Accept suggestion 1"));
  click("Accept selected angles");
  await screen.findByRole("button", {
    name: "Retire refused acceptance after review",
  });
  expect(p.onAccepted).not.toHaveBeenCalled();
  expect(screen.getByLabelText("Accept suggestion 1")).toHaveProperty(
    "disabled",
    true,
  );
  click("Retire refused acceptance after review");
  fireEvent.click(screen.getByLabelText("Accept suggestion 1"));
  click("Accept selected angles");
  await waitFor(() => expect(p.onAccepted).toHaveBeenCalledOnce());
  const commands = h.request.mock.calls.filter(([, init]) => init?.method);
  expect(commands).toHaveLength(2);
  expect(commands[1][1].headers["Idempotency-Key"]).not.toBe(
    commands[0][1].headers["Idempotency-Key"],
  );
});

it("retains a refused cancel key when authoritative readback fails and permits only its exact retry", async () => {
  let writes = 0;
  h.request.mockImplementation(async (path, init) => {
    if (init?.method) {
      writes++;
      throw Object.assign(Error("concurrent claim"), { status: 409 });
    }
    if (path.includes("requests/") && writes > 0)
      throw Error("Status read failed");
    const value = status({
      state: "pending",
      errorCode: null,
      canCancel: true,
    });
    return path.includes("requests/") ? value : { items: [value] };
  });
  render(<AngleSuggestions {...props()} />);
  fireEvent.click(
    await screen.findByRole("button", { name: "Open angle request" }),
  );
  fireEvent.click(
    await screen.findByRole("button", { name: "Request angle cancellation" }),
  );
  await screen.findByText(/outcome is uncertain/);
  expect(
    screen.queryByRole("button", {
      name: "Retire saved cancellation after review",
    }),
  ).toBeNull();
  click("Retry exact command");
  await waitFor(() => expect(writes).toBe(2));
  const commands = h.request.mock.calls.filter(([, init]) => init?.method);
  expect(commands[1]).toEqual(commands[0]);
});

const ok = (id = requestId, rid = resultId) =>
  status({
    id,
    state: "succeeded",
    version: 2,
    attempt: 1,
    errorCode: null,
    resultId: rid,
  });
const rid2 = "10000000-0000-4000-8000-000000000004",
  did2 = "10000000-0000-4000-8000-000000000005";
const regular = async (name: string) => {
  fireEvent.click(await screen.findByRole("button", { name }));
};
const openOne = async () => {
  await regular("Open angle request");
  await regular("Read verified suggestions");
};
const select = async () => {
  fireEvent.click(await screen.findByLabelText("Accept suggestion 1"));
};
it("does not offer cancellation for a claimed request reported by newly refreshed history", async () => {
  let claimed = false;
  h.request.mockImplementation(async (path) => {
    const row = status({
      state: claimed ? "running" : "pending",
      version: claimed ? 2 : 1,
      errorCode: null,
      canCancel: !claimed,
    });
    return path.includes("requests/") ? row : { items: [row] };
  });
  render(<AngleSuggestions {...props()} />);
  await regular("Open angle request");
  await screen.findByRole("button", { name: "Request angle cancellation" });
  claimed = true;
  await act(async () => click("Refresh angle request history"));

  expect(
    screen.queryByRole("button", { name: "Request angle cancellation" }) ===
      null,
  ).toBe(true);
});
it("withdraws previously verified suggestions on 404 of that same result", async () => {
  let gone = false;
  h.request.mockImplementation(async (path) => {
    if (path.includes("requests/")) return ok();
    if (path.includes("suggestion-results/")) {
      if (gone) throw Object.assign(Error("gone"), { status: 404 });
      return result([1]);
    }
    return { items: [ok()] };
  });
  render(<AngleSuggestions {...props()} />);
  await openOne();
  await select();
  gone = true;
  await act(async () => click("Read verified suggestions"));
  await screen.findByRole("alert");

  expect(!!screen.queryByText("Verified angle 0")).toBe(false);
});
it("a rejected acceptance without authoritative readback cannot be retired by opening an unrelated verified request", async () => {
  let conflict = false;
  h.request.mockImplementation(async (path, init) => {
    if (init?.method) {
      conflict = true;
      throw Object.assign(Error("collision"), { status: 409 });
    }
    if (path.includes(`requests/${rid2}`)) return ok(rid2, did2);
    if (path.includes(`requests/${requestId}`)) {
      if (conflict) throw Error("No readback");
      return ok();
    }
    if (path.includes(`suggestion-results/${did2}`))
      return { ...result(), requestId: rid2, id: did2, adapterId: "second" };
    if (path.includes("suggestion-results/")) return result();
    return { items: [ok(), ok(rid2, did2)] };
  });
  render(<AngleSuggestions {...props()} />);
  fireEvent.click(
    (await screen.findAllByRole("button", { name: "Open angle request" }))[0],
  );
  await regular("Read verified suggestions");
  await select();
  click("Accept selected angles");
  await screen.findByText(/outcome is uncertain/);
  const retire = () =>
    !!screen.queryByRole("button", {
      name: "Retire refused acceptance after review",
    });
  expect(retire()).toBe(false);
  fireEvent.click(
    screen.getAllByRole("button", { name: "Open angle request" })[1],
  );
  await act(async () => {});
  await regular("Read verified suggestions");
  await screen.findByText(/second ·/);
  expect(retire()).toBe(false);
});
it("a failed history read does not tell the user there were no prior requests", async () => {
  h.request.mockRejectedValue(Error("read failed"));
  render(<AngleSuggestions {...props()} />);
  await screen.findByRole("alert");
  const label = !!screen.queryByText(/No saved angle requests/);

  expect(label).toBe(false);
});
it("renders a valid worker result with a 1001-codepoint description under the 2000-codepoint limit", async () => {
  const value = result();
  value.suggestions[0].description = "😀".repeat(1001);
  h.request.mockImplementation(async (path) =>
    path.includes("requests/")
      ? ok()
      : path.includes("suggestion-results/")
        ? value
        : { items: [ok()] },
  );
  render(<AngleSuggestions {...props()} />);
  await openOne();
  await act(async () => {});

  expect(!!screen.queryByLabelText("Accept suggestion 1")).toBe(true);
});
it("a non-confirming cancel response followed by exact still-cancellable pending status retains the cancellation key", async () => {
  const row = status({ state: "pending", errorCode: null, canCancel: true });
  h.request.mockImplementation(async (path, init) =>
    init?.method
      ? { ...row, id: rid2, state: "cancelled" }
      : path.includes("requests/")
        ? row
        : { items: [row] },
  );
  render(<AngleSuggestions {...props()} />);
  await regular("Open angle request");
  await regular("Request angle cancellation");
  await act(async () => {});

  expect(sessionStorage.length).toBe(1);
});
it("refreshing the same result preserves a still-unaccepted selection", async () => {
  h.request.mockImplementation(async (path) =>
    path.includes("requests/")
      ? ok()
      : path.includes("suggestion-results/")
        ? result()
        : { items: [ok()] },
  );
  render(<AngleSuggestions {...props()} />);
  await openOne();
  await select();
  await act(async () => click("Read verified suggestions"));
  expect(
    (screen.getByLabelText("Accept suggestion 1") as HTMLInputElement).checked,
  ).toBe(true);
});

it("withdraws selected suggestions when authoritative history removes their result proof", async () => {
  let withdrawn = false;
  h.request.mockImplementation(async (path) => {
    if (path.includes("requests/")) return ok();
    if (path.includes("suggestion-results/")) return result();
    return {
      items: [
        withdrawn
          ? status({
              state: "succeeded",
              version: 2,
              errorCode: null,
              resultId: null,
            })
          : ok(),
      ],
    };
  });
  render(<AngleSuggestions {...props()} />);
  await openOne();
  await select();
  withdrawn = true;
  await act(async () => click("Refresh angle request history"));
  expect(screen.getByText(/result evidence is incomplete/)).toBeTruthy();
  expect(screen.queryByText("Verified angle 0")).toBeNull();
  expect(
    screen.queryByRole("button", { name: "Accept selected angles" }),
  ).toBeNull();
});

it("cannot retire an unreadable cancellation conflict by reading another request's result", async () => {
  let conflict = false;
  const pending = status({
    state: "pending",
    errorCode: null,
    canCancel: true,
  });
  h.request.mockImplementation(async (path, init) => {
    if (init?.method) {
      conflict = true;
      throw Object.assign(Error("conflict"), { status: 409 });
    }
    if (path.endsWith(`/requests/${requestId}`)) {
      if (conflict) throw Error("Unreadable");
      return pending;
    }
    if (path.endsWith(`/requests/${rid2}`)) return ok(rid2, did2);
    if (path.endsWith(`/suggestion-results/${did2}`))
      return { ...result(), id: did2, requestId: rid2, adapterId: "second" };
    return { items: [pending, ok(rid2, did2)] };
  });
  render(<AngleSuggestions {...props()} />);
  fireEvent.click(
    (await screen.findAllByRole("button", { name: "Open angle request" }))[0],
  );
  await regular("Request angle cancellation");
  await screen.findByText(/outcome is uncertain/);
  fireEvent.click(
    screen.getAllByRole("button", { name: "Open angle request" })[1],
  );
  await regular("Read verified suggestions");
  await screen.findByText(/second ·/);
  expect(
    screen.queryByRole("button", {
      name: "Retire saved cancellation after review",
    }),
  ).toBeNull();
  expect(sessionStorage.length).toBe(1);
});

it("re-reads accepted lifecycle before offering rows and withdraws cached rows if that read fails", async () => {
  let fail = false;
  const p = props();
  h.request.mockImplementation(async (path) => {
    if (path.includes("requests/")) return ok();
    if (path.includes("suggestion-results/")) {
      if (fail) throw Object.assign(Error("Gone"), { status: 404 });
      return result([0]);
    }
    return { items: [ok()] };
  });
  render(<AngleSuggestions {...p} />);
  await openOne();
  await screen.findByText(/Previously accepted · Active/);
  fail = true;
  await act(async () => click("Refresh accepted angles in the angle list"));
  expect(p.onAccepted).not.toHaveBeenCalled();
  expect(screen.queryByText("Verified angle 0")).toBeNull();
  expect(
    screen.queryByRole("button", {
      name: "Refresh accepted angles in the angle list",
    }),
  ).toBeNull();
  expect(screen.getByRole("alert").textContent).toContain(
    "Suggestions could not be verified",
  );
});
