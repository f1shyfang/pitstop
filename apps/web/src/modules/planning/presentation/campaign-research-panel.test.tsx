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
import { CampaignResearchPanel } from "./campaign-research-panel";

const context = vi.hoisted(() => ({
  request: vi.fn(),
  key: vi.fn(),
  workspace: {
    actor: { id: "actor-a" },
    generation: 1,
    status: "ready",
    selectedWorkspace: { id: "workspace-a", role: "owner" },
  },
  auth: { isLoaded: true, isSignedIn: true, sessionId: "session-a" },
}));
vi.mock("@clerk/nextjs", () => ({ useAuth: () => context.auth }));
vi.mock("@/components/providers/workspace-provider", () => ({
  useWorkspace: () => ({
    ...context.workspace,
    current: () => context.workspace,
  }),
}));
vi.mock("../client/api", () => ({
  usePlanningFetch: () => context.request,
  idempotencyKey: () => context.key(),
}));
const campaign = {
  id: "campaign-a",
  version: 5,
  state: "draft" as const,
  objectiveText: "Saved goal",
};
const use = {
  version: 3,
  opportunityId: "opportunity-a",
  opportunityVersion: 2,
  insightId: "insight-a",
  insightVersion: 4,
  audienceId: "audience-a",
  audienceVersion: 1,
  state: "stale",
  available: false,
};
const reference = (overrides = {}) => ({
  campaignId: campaign.id,
  campaignVersion: 5,
  researchEpoch: 3,
  use,
  ...overrides,
});
const detached = () =>
  reference({ campaignVersion: 6, researchEpoch: 4, use: null });
const props = () => ({
  campaign,
  dirty: false,
  blocked: false,
  onLockChange: vi.fn(),
  onDetached: vi.fn(),
  onReload: vi.fn(),
});
const writes = () =>
  context.request.mock.calls.filter(([, init]) => init?.method === "POST");
function held<T>() {
  let resolve!: (value: T) => void;
  let reject!: (reason: unknown) => void;
  const promise = new Promise<T>((yes, no) => {
    resolve = yes;
    reject = no;
  });
  return { promise, resolve, reject };
}
async function confirmDetach() {
  fireEvent.click(
    await screen.findByRole("button", { name: "Detach research" }),
  );
  fireEvent.click(screen.getByRole("button", { name: "Confirm detach" }));
}
beforeEach(() => {
  context.workspace = {
    actor: { id: "actor-a" },
    generation: 1,
    status: "ready",
    selectedWorkspace: { id: "workspace-a", role: "owner" },
  };
  context.auth = { isLoaded: true, isSignedIn: true, sessionId: "session-a" };
  context.key.mockReset().mockReturnValue("exact-intent");
  context.request.mockReset();
  context.request.mockImplementation(async (path, init) =>
    init?.method === "POST"
      ? detached()
      : path.endsWith("/research")
        ? reference()
        : { ...campaign, version: 6 },
  );
});
afterEach(cleanup);
it.each([
  ["stale", false, "Research use is stale."],
  ["revoked", false, "Research use is revoked."],
  ["current", false, "Research use is unavailable in this configuration."],
  ["current", true, "Research use is current."],
])(
  "renders exact safe %s use without inventing readiness",
  async (state, available, text) => {
    context.request.mockResolvedValue(
      reference({ use: { ...use, state, available } }),
    );
    render(<CampaignResearchPanel {...props()} />);
    await screen.findByText(text);
    expect(
      screen.getByText(
        /Opportunity opportunity-a.*Version 2; Insight insight-a.*Version 4/,
      ),
    ).toBeTruthy();
    expect(
      screen.queryByRole("button", { name: /link|opportunity|share/i }),
    ).toBeNull();
  },
);
it("does not confuse initial failure with no research, and retries read only", async () => {
  context.request.mockRejectedValueOnce(new Error("Research unavailable"));
  render(<CampaignResearchPanel {...props()} />);
  await screen.findByText("Research unavailable");
  expect(screen.queryByText("No research link is selected.")).toBeNull();
  fireEvent.click(screen.getByRole("button", { name: "Retry research" }));
  await screen.findByText("Research use is stale.");
  expect(writes()).toHaveLength(0);
});
it("requires named confirmation and sends the exact version only once", async () => {
  const p = props();
  render(<CampaignResearchPanel {...p} />);
  fireEvent.click(
    await screen.findByRole("button", { name: "Detach research" }),
  );
  expect(writes()).toHaveLength(0);
  fireEvent.click(screen.getByRole("button", { name: "Keep research" }));
  expect(writes()).toHaveLength(0);
  await confirmDetach();
  await screen.findByText(/Research detached/);
  expect(writes()).toHaveLength(1);
  expect(writes()[0]?.[1]).toMatchObject({
    headers: { "Idempotency-Key": "exact-intent" },
    body: JSON.stringify({ action: "detach", expectedCampaignVersion: 5 }),
  });
  expect(p.onDetached).toHaveBeenCalledWith(6);
});
it("blocks detach for dirty fields or concurrent campaign work", async () => {
  const p = props();
  const view = render(<CampaignResearchPanel {...p} dirty />);
  expect(
    (
      (await screen.findByRole("button", {
        name: "Detach research",
      })) as HTMLButtonElement
    ).disabled,
  ).toBe(true);
  expect(screen.getByText(/Save your campaign changes/)).toBeTruthy();
  view.rerender(<CampaignResearchPanel {...p} blocked />);
  expect(
    (
      screen.getByRole("button", {
        name: "Detach research",
      }) as HTMLButtonElement
    ).disabled,
  ).toBe(true);
  expect(writes()).toHaveLength(0);
});
it.each(["review", "approved", "archived"] as const)(
  "keeps %s history read-only and requires existing explicit revision",
  async (state) => {
    render(
      <CampaignResearchPanel {...props()} campaign={{ ...campaign, state }} />,
    );
    await screen.findByText("Research use is stale.");
    expect(
      screen.queryByRole("button", { name: "Detach research" }),
    ).toBeNull();
    if (state !== "archived")
      expect(screen.getByText(/Use Revise/)).toBeTruthy();
    expect(writes()).toHaveLength(0);
  },
);
it("keeps original key and bytes after a lost reply and failed reconciliation", async () => {
  const p = props();
  let failRead = false;
  context.request.mockImplementation(async (_path, init) => {
    if (init?.method === "POST") {
      failRead = true;
      throw new Error("Reply lost");
    }
    if (failRead) throw new Error("Readback failed");
    return reference();
  });
  render(<CampaignResearchPanel {...p} />);
  await confirmDetach();
  await screen.findByText("Reply lost");
  fireEvent.click(
    screen.getByRole("button", { name: "Reload current campaign" }),
  );
  await screen.findByText("Readback failed");
  expect(p.onLockChange).toHaveBeenLastCalledWith(true);
  context.request.mockImplementation(async (_path, init) =>
    init?.method === "POST" ? detached() : reference(),
  );
  fireEvent.click(screen.getByRole("button", { name: "Retry exact detach" }));
  await screen.findByText(/Research detached/);
  expect(writes()).toHaveLength(2);
  expect(writes()[1]?.[1]).toEqual(writes()[0]?.[1]);
  expect(context.key).toHaveBeenCalledTimes(1);
});
it("resolves a lost acknowledged detach only from a later matching no-link campaign read", async () => {
  const p = props();
  let committed = false;
  context.request.mockImplementation(async (path, init) => {
    if (init?.method === "POST") {
      committed = true;
      throw new Error("Reply lost");
    }
    return path.endsWith("/research")
      ? committed
        ? detached()
        : reference()
      : { ...campaign, version: 6 };
  });
  render(<CampaignResearchPanel {...p} />);
  await confirmDetach();
  await screen.findByText("Reply lost");
  fireEvent.click(
    screen.getByRole("button", { name: "Reload current campaign" }),
  );
  await screen.findByText(/Current readback confirms no research link/);
  expect(p.onReload).toHaveBeenCalledWith({ ...campaign, version: 6 });
  expect(p.onLockChange).toHaveBeenLastCalledWith(false);
  expect(writes()).toHaveLength(1);
});
it("does not release an uncertain command on old or still-linked successful reads", async () => {
  const p = props();
  context.request.mockImplementation(async (path, init) => {
    if (init?.method === "POST") throw new Error("Reply lost");
    return path.endsWith("/research") ? reference() : campaign;
  });
  render(<CampaignResearchPanel {...p} />);
  await confirmDetach();
  await screen.findByText("Reply lost");
  fireEvent.click(
    screen.getByRole("button", { name: "Reload current campaign" }),
  );
  await screen.findByText(/outcome is still unresolved/);
  expect(p.onReload).not.toHaveBeenCalled();
  expect(p.onLockChange).toHaveBeenLastCalledWith(true);
});
it("requires explicit discard before reloading a conflict over later unsaved fields", async () => {
  const p = props();
  context.request.mockImplementation(async (path, init) => {
    if (init?.method === "POST")
      throw Object.assign(new Error("Changed"), { status: 409 });
    return path.endsWith("/research") ? reference() : campaign;
  });
  const view = render(<CampaignResearchPanel {...p} />);
  await confirmDetach();
  await screen.findByText(/campaign changed. Reload/);
  view.rerender(<CampaignResearchPanel {...p} dirty />);
  fireEvent.click(
    screen.getByRole("button", { name: "Reload current campaign" }),
  );
  await screen.findByRole("dialog", {
    name: "Discard unsaved campaign changes and reload?",
  });
  expect(p.onReload).not.toHaveBeenCalled();
  fireEvent.click(screen.getByRole("button", { name: "Keep editing" }));
  expect(p.onReload).not.toHaveBeenCalled();
  expect(writes()).toHaveLength(1);
});
it.each(["workspace", "actor", "generation", "session", "role"])(
  "ignores a late detach after %s changes",
  async (change) => {
    const p = props();
    const post = held<unknown>();
    context.request.mockImplementation(async (_path, init) =>
      init?.method === "POST" ? post.promise : reference(),
    );
    const view = render(<CampaignResearchPanel {...p} />);
    await confirmDetach();
    if (change === "session")
      context.auth = { ...context.auth, sessionId: "session-b" };
    else
      context.workspace = {
        ...context.workspace,
        ...(change === "actor"
          ? { actor: { id: "actor-b" } }
          : change === "generation"
            ? { generation: 2 }
            : {
                selectedWorkspace: {
                  id: change === "workspace" ? "workspace-b" : "workspace-a",
                  role: change === "role" ? "member" : "owner",
                },
              }),
      };
    view.rerender(<CampaignResearchPanel {...p} />);
    await act(async () => post.resolve(detached()));
    expect(p.onDetached).not.toHaveBeenCalled();
    expect(screen.queryByText(/Research detached/)).toBeNull();
    if (change === "role")
      expect(
        screen.queryByRole("button", { name: "Detach research" }),
      ).toBeNull();
  },
);
it("refuses a mismatched research version and malformed current readback", async () => {
  context.request.mockResolvedValue(reference({ campaignVersion: 7 }));
  render(<CampaignResearchPanel {...props()} />);
  expect(
    (
      (await screen.findByRole("button", {
        name: "Detach research",
      })) as HTMLButtonElement
    ).disabled,
  ).toBe(true);
  fireEvent.click(
    screen.getByRole("button", { name: "Reload current campaign" }),
  );
  await screen.findByText(/changed during readback/);
  expect(writes()).toHaveLength(0);
});
it("checks live owner membership again before issuing a confirmed command", async () => {
  render(<CampaignResearchPanel {...props()} />);
  fireEvent.click(
    await screen.findByRole("button", { name: "Detach research" }),
  );
  context.workspace = {
    ...context.workspace,
    selectedWorkspace: { id: "workspace-a", role: "member" },
  };
  fireEvent.click(screen.getByRole("button", { name: "Confirm detach" }));
  expect(writes()).toHaveLength(0);
});
it("ignores an old research read after a new scope loads", async () => {
  const old = held<unknown>();
  context.request.mockImplementationOnce(() => old.promise);
  const p = props();
  const view = render(<CampaignResearchPanel {...p} />);
  context.workspace = {
    ...context.workspace,
    generation: 2,
    selectedWorkspace: { id: "workspace-b", role: "owner" },
  };
  context.request.mockResolvedValue(
    reference({ use: { ...use, insightId: "new-scope-insight" } }),
  );
  view.rerender(<CampaignResearchPanel {...p} />);
  await screen.findByText(/new-scope-insight/);
  await act(async () => old.resolve(reference()));
  expect(screen.queryByText(/Insight insight-a/)).toBeNull();
});
it("locks campaign edits while an explicitly approved reload is in flight", async () => {
  const current = held<unknown>();
  const p = props();
  render(<CampaignResearchPanel {...p} />);
  await screen.findByText("Research use is stale.");
  context.request.mockRejectedValueOnce(new Error("Read failed"));
  fireEvent.click(screen.getByRole("button", { name: "Refresh research" }));
  await screen.findByText("Read failed");
  context.request.mockImplementation((path) =>
    path.endsWith("/research") ? Promise.resolve(reference()) : current.promise,
  );
  fireEvent.click(
    screen.getByRole("button", { name: "Reload current campaign" }),
  );
  expect(p.onLockChange).toHaveBeenLastCalledWith(true);
  await act(async () => current.resolve(campaign));
  await waitFor(() => expect(p.onReload).toHaveBeenCalledWith(campaign));
  expect(p.onLockChange).toHaveBeenLastCalledWith(false);
});
it("does not adopt an older saved version or silently overwrite newer local ownership", async () => {
  const post = held<unknown>();
  const p = props();
  context.request.mockImplementation(async (_path, init) =>
    init?.method === "POST" ? post.promise : reference(),
  );
  const view = render(<CampaignResearchPanel {...p} />);
  await confirmDetach();
  view.rerender(
    <CampaignResearchPanel {...p} campaign={{ ...campaign, version: 7 }} />,
  );
  await act(async () => post.resolve(detached()));
  await screen.findByText(/command returned a newer campaign/);
  expect(p.onDetached).not.toHaveBeenCalled();
  context.request.mockImplementation(async (path) =>
    path.endsWith("/research") ? detached() : { ...campaign, version: 6 },
  );
  fireEvent.click(
    screen.getByRole("button", { name: "Reload current campaign" }),
  );
  await screen.findByText(/changed during readback/);
  expect(p.onReload).not.toHaveBeenCalled();
});
it("retains the exact command after an ambiguous HTTP timeout", async () => {
  context.request.mockImplementation(async (_path, init) => {
    if (init?.method === "POST")
      throw Object.assign(new Error("Timed out"), { status: 408 });
    return reference();
  });
  render(<CampaignResearchPanel {...props()} />);
  await confirmDetach();
  await screen.findByText("Timed out");
  fireEvent.click(screen.getByRole("button", { name: "Retry exact detach" }));
  await waitFor(() => expect(writes()).toHaveLength(2));
  expect(writes()[1]?.[1]).toEqual(writes()[0]?.[1]);
  expect(context.key).toHaveBeenCalledTimes(1);
});
