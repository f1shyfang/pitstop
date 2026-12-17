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
import {
  useWorkspace,
  WorkspaceProvider,
} from "@/components/providers/workspace-provider";
import Pitstop from "./app";
import { CampaignProposalReview } from "./campaign-proposal-review";
import {
  useWorkspaceChatRecoveryHost,
  WorkspaceChatRecoveryProvider,
} from "./workspace-chat-recovery";

const threadId = "10000000-0000-4000-8000-000000000002";
const chatScope = vi.hoisted(() => ({
  path: "/home/planning/10000000-0000-4000-8000-000000000002",
  subject: "clerk-a",
  session: "session-a",
  signedIn: true,
}));
vi.mock("next/navigation", () => ({
  usePathname: () => chatScope.path,
  useRouter: () => ({ push: vi.fn(), replace: vi.fn() }),
}));
vi.mock("@/modules/billing/client/PilotUsage", () => ({
  PilotAccountStatus: () => null,
}));
vi.mock("@/modules/performance/client/HomeSummary", () => ({
  HomeSummary: () => null,
}));
vi.mock("./brand", () => ({ Brand: () => null }));
vi.mock("./extras", () => ({ Extras: () => null }));
vi.mock("./settings", () => ({ Settings: () => null }));
vi.mock("./strategy", () => ({ Strategy: () => null }));
vi.mock("./studio", () => ({ Studio: () => null }));

vi.mock("@clerk/nextjs", () => ({
  useAuth: () => ({
    isLoaded: true,
    isSignedIn: chatScope.signedIn,
    userId: chatScope.subject,
    sessionId: chatScope.session,
  }),
  useClerk: () => ({ signOut: async () => {} }),
  useUser: () => ({ isLoaded: true, user: null }),
}));
beforeEach(() => {
  Object.defineProperty(HTMLElement.prototype, "scrollTo", {
    configurable: true,
    value: vi.fn(),
  });
});
afterEach(() => {
  cleanup();
  Object.assign(chatScope, {
    path: `/home/planning/${threadId}`,
    subject: "clerk-a",
    session: "session-a",
    signedIn: true,
  });
  vi.useRealTimers();
  vi.unstubAllGlobals();
  vi.restoreAllMocks();
});

const requestId = "10000000-0000-4000-8000-000000000001";
const owner = {
  id: "workspace-a",
  name: "Workspace",
  role: "owner",
  joinedAt: "2026-01-01T00:00:00Z",
};
const success = (data: unknown) => Response.json({ data });
const failure = (status: number) =>
  Response.json(
    {
      error: {
        code: status === 404 ? "NOT_FOUND" : "FORBIDDEN",
        message: "Request unavailable.",
      },
    },
    { status },
  );
function bootstrap(selected: typeof owner | null = owner) {
  return success({
    actor: {
      id: "actor-a",
      displayName: "Actor",
      email: "actor@example.test",
      imageUrl: null,
      timezone: "UTC",
      region: null,
    },
    workspaces: selected ? [selected] : [],
    selectedWorkspaceId: selected?.id ?? null,
    preferenceVersion: 1,
    nextWorkspaceCursor: null,
  });
}

const proposalId = "20000000-0000-4000-8000-000000000001";
const messageId = "20000000-0000-4000-8000-000000000002";
const campaignId = "20000000-0000-4000-8000-000000000003";
const detail = () => ({
  id: proposalId,
  threadId,
  requestId,
  messageId,
  version: 1,
  state: "proposed",
  draft: { objectiveText: "Original objective" },
  acceptedCampaignId: null,
});
function base(path: string, init?: RequestInit) {
  if (path === "/api/identity/bootstrap") return bootstrap();
  if (path.includes(`/requests/${requestId}`))
    return success({
      id: requestId,
      version: 2,
      state: "succeeded",
      errorCode: null,
      canCancel: false,
      cancellationPending: false,
    });
  if (path.includes(`/threads/${threadId}/messages`))
    return success({
      items: [
        {
          id: messageId,
          sequence: 1,
          role: "assistant",
          text: "A campaign proposal",
          intent: "general",
          requestId,
          proposalId,
          requestState: "succeeded",
        },
      ],
      nextBeforeSequence: null,
    });
  if (path.includes(`/threads/${threadId}?`))
    return success({ id: threadId, title: "Test thread", version: 1 });
  if (path.includes(`/proposals/${proposalId}`)) return success(detail());
  if (init?.method === "POST") throw Error("Unexpected write");
  return success({ items: [], nextCursor: null });
}
const mount = () =>
  render(
    <WorkspaceProvider>
      <Pitstop />
    </WorkspaceProvider>,
  );
const tap = (name: string) =>
  fireEvent.click(screen.getByRole("button", { name }));
it("opens a verified message proposal only on inspection and saves a reviewed replacement", async () => {
  const writes: RequestInit[] = [];
  let reads = 0;
  vi.stubGlobal(
    "fetch",
    vi.fn(async (path: string, init?: RequestInit) => {
      if (path.includes(`/proposals/${proposalId}/accept`)) {
        writes.push(init ?? {});
        return success({
          proposalId,
          state: "accepted",
          version: 2,
          campaignId,
        });
      }
      if (path.includes(`/proposals/${proposalId}`)) reads++;
      return base(path, init);
    }),
  );
  mount();
  await screen.findByText("A campaign proposal");
  expect(reads).toBe(0);
  tap("Review campaign proposal");
  await screen.findByLabelText("Reviewed objective");
  expect(
    screen.getByText("Original objective", { selector: "p" }),
  ).toBeTruthy();
  fireEvent.change(screen.getByLabelText("Reviewed objective"), {
    target: { value: "My reviewed objective" },
  });
  tap("Save campaign draft");
  await screen.findByRole("link", { name: "Open saved campaign" });
  expect(writes).toHaveLength(1);
  expect(JSON.parse(writes[0].body as string)).toEqual({
    expectedVersion: 1,
    reviewedDraft: { objectiveText: "My reviewed objective" },
  });
  expect(
    screen
      .getByRole("link", { name: "Open saved campaign" })
      .getAttribute("href"),
  ).toBe(`/strategy/campaign/${campaignId}`);
  expect(
    screen.getByText("Campaign draft saved. It is not approved or scheduled."),
  ).toBeTruthy();
});

const objective = () =>
  screen.getByLabelText("Reviewed objective") as HTMLTextAreaElement;
const edit = (value: string) =>
  fireEvent.change(objective(), { target: { value } });
async function inspect() {
  await screen.findByText("A campaign proposal");
  tap("Review campaign proposal");
  await screen.findByLabelText("Reviewed objective");
}
const receipt = (state = "accepted") =>
  success({
    proposalId,
    state,
    version: 2,
    campaignId: state === "accepted" ? campaignId : null,
  });
it.each(["lost", "malformed", "held"] as const)(
  "locks one exact decision through %s and restores it after same-scope recheck",
  async (mode) => {
    const writes: RequestInit[] = [];
    let settle: ((response: Response) => void) | undefined;
    vi.stubGlobal("fetch", async (path: string, init?: RequestInit) => {
      if (path.includes(`/proposals/${proposalId}/accept`)) {
        writes.push(init ?? {});
        if (writes.length > 1) return receipt();
        if (mode === "held")
          return new Promise<Response>((resolve) => {
            settle = resolve;
          });
        if (mode === "malformed")
          return success({
            proposalId,
            state: "accepted",
            version: 2,
            campaignId: null,
          });
        throw Error("lost response");
      }
      return base(path, init);
    });
    mount();
    await inspect();
    edit("Exact reviewed draft");
    await act(async () => {
      tap("Save campaign draft");
    });
    expect(writes).toHaveLength(1);
    await act(async () => {
      window.dispatchEvent(new Event("focus"));
    });
    await screen.findByLabelText("Reviewed objective");
    expect(objective().value).toBe("Exact reviewed draft");
    expect(objective().disabled).toBe(true);
    expect(writes).toHaveLength(1);
    if (mode === "held")
      await act(async () => {
        settle?.(receipt());
      });
    else {
      await waitFor(() =>
        expect(
          (
            screen.getByRole("button", {
              name: "Retry exact decision",
            }) as HTMLButtonElement
          ).disabled,
        ).toBe(false),
      );
      await act(async () => tap("Retry exact decision"));
      expect(writes).toHaveLength(2);
      expect(writes[1].body).toBe(writes[0].body);
      expect(new Headers(writes[1].headers).get("Idempotency-Key")).toBe(
        new Headers(writes[0].headers).get("Idempotency-Key"),
      );
    }
    if (mode !== "held")
      await screen.findByRole("link", { name: "Open saved campaign" });
    else await screen.findByRole("button", { name: "Retry exact decision" }); // Generation abort leaves outcome unknown.
  },
);
it("retains dirty text after transient read failure and requires successful read before a fresh decision", async () => {
  let fail = false;
  const writes: RequestInit[] = [];
  vi.stubGlobal("fetch", async (path: string, init?: RequestInit) => {
    if (path.includes(`/proposals/${proposalId}/accept`)) {
      writes.push(init ?? {});
      return receipt();
    }
    if (path.includes(`/proposals/${proposalId}`) && fail)
      throw Error("temporary");
    return base(path, init);
  });
  mount();
  await inspect();
  edit("Unsaved reviewed text");
  fail = true;
  tap("Reload current proposal");
  await screen.findByRole("alert");
  expect(objective().value).toBe("Unsaved reviewed text");
  tap("Save campaign draft");
  expect(writes).toHaveLength(0);
  fail = false;
  tap("Reload current proposal");
  await waitFor(() =>
    expect(
      (
        screen.getByRole("button", {
          name: "Save campaign draft",
        }) as HTMLButtonElement
      ).disabled,
    ).toBe(false),
  );
  tap("Save campaign draft");
  await screen.findByRole("link", { name: "Open saved campaign" });
  expect(writes).toHaveLength(1);
});
it("a conflict needs successful current reload and explicit review while preserving edits", async () => {
  let version = 1;
  const writes: RequestInit[] = [];
  vi.stubGlobal("fetch", async (path: string, init?: RequestInit) => {
    if (path.includes(`/proposals/${proposalId}/accept`)) {
      writes.push(init ?? {});
      if (writes.length === 1) return failure(409);
      return success({ proposalId, state: "accepted", version: 3, campaignId });
    }
    if (path.includes(`/proposals/${proposalId}`))
      return success({
        ...detail(),
        version,
        draft: {
          objectiveText:
            version === 1 ? "Original objective" : "Updated original",
        },
      });
    return base(path, init);
  });
  mount();
  await inspect();
  edit("My edits");
  tap("Save campaign draft");
  await screen.findByRole("alert");
  expect(
    (
      screen.getByRole("button", {
        name: "Use current proposal version with my reviewed edits",
      }) as HTMLButtonElement
    ).disabled,
  ).toBe(true);
  version = 2;
  tap("Reload current proposal");
  await screen.findByText("Updated original");
  expect(objective().value).toBe("My edits");
  tap("Use current proposal version with my reviewed edits");
  tap("Save campaign draft");
  await screen.findByRole("link", { name: "Open saved campaign" });
  expect(JSON.parse(writes[1].body as string)).toEqual({
    expectedVersion: 2,
    reviewedDraft: { objectiveText: "My edits" },
  });
  expect(new Headers(writes[1].headers).get("Idempotency-Key")).not.toBe(
    new Headers(writes[0].headers).get("Idempotency-Key"),
  );
});
it.each(["role", "session", "actor", "joinedAt", "workspace"] as const)(
  "does not restore private dirty review after %s changes",
  async (change) => {
    let changed = false;
    vi.stubGlobal("fetch", async (path: string, init?: RequestInit) => {
      if (path === "/api/identity/bootstrap" && changed) {
        const data = await bootstrap({
          ...owner,
          ...(change === "role"
            ? { role: "member" }
            : change === "joinedAt"
              ? { joinedAt: "2026-02-01T00:00:00Z" }
              : change === "workspace"
                ? { id: "workspace-b" }
                : {}),
        }).json();
        if (change === "actor") data.data.actor.id = "actor-b";
        return Response.json(data);
      }
      return base(path, init);
    });
    mount();
    await inspect();
    edit("Private unsaved text");
    changed = true;
    if (change === "session") chatScope.session = "session-b";
    await act(async () => {
      window.dispatchEvent(new Event("focus"));
    });
    await screen.findByText("A campaign proposal");
    expect(screen.queryByDisplayValue("Private unsaved text")).toBeNull();
    expect(screen.queryByLabelText("Reviewed objective")).toBeNull();
  },
);
it.each(["lost", "dirty"] as const)(
  "retains %s review through bootstrap error then healthy retry",
  async (mode) => {
    let fail = false;
    const writes: RequestInit[] = [];
    vi.stubGlobal("fetch", async (path: string, init?: RequestInit) => {
      if (path === "/api/identity/bootstrap" && fail) throw Error("offline");
      if (path.includes(`/proposals/${proposalId}/accept`)) {
        writes.push(init ?? {});
        throw Error("lost");
      }
      return base(path, init);
    });
    mount();
    await inspect();
    edit("Retained review");
    if (mode === "lost") await act(async () => tap("Save campaign draft"));
    fail = true;
    await act(async () => {
      window.dispatchEvent(new Event("focus"));
    });
    await screen.findAllByRole("button", { name: "Retry" });
    fail = false;
    fireEvent.click(screen.getAllByRole("button", { name: "Retry" })[0]);
    await screen.findByLabelText("Reviewed objective");
    expect(objective().value).toBe("Retained review");
    expect(writes).toHaveLength(mode === "lost" ? 1 : 0);
    if (mode === "lost")
      await screen.findByRole("button", { name: "Retry exact decision" });
  },
);
it("rejects explicitly with exact retry and no campaign", async () => {
  const writes: RequestInit[] = [];
  vi.stubGlobal("fetch", async (path: string, init?: RequestInit) => {
    if (path.includes(`/proposals/${proposalId}/reject`)) {
      writes.push(init ?? {});
      if (writes.length === 1) throw Error("lost");
      return receipt("rejected");
    }
    return base(path, init);
  });
  mount();
  await inspect();
  edit("Unsaved edits");
  expect(
    (
      screen.getByRole("button", {
        name: "Reject proposal",
      }) as HTMLButtonElement
    ).disabled,
  ).toBe(true);
  fireEvent.click(
    screen.getByLabelText("Reject without saving my reviewed edits"),
  );
  tap("Reject proposal");
  await screen.findByRole("button", { name: "Retry exact decision" });
  tap("Retry exact decision");
  await screen.findByText(
    "Proposal rejected. No campaign draft was created by this decision.",
  );
  expect(writes).toHaveLength(2);
  expect(JSON.parse(writes[0].body as string)).toEqual({ expectedVersion: 1 });
  expect(writes[1].body).toBe(writes[0].body);
  expect(
    screen.queryByRole("link", { name: "Open saved campaign" }),
  ).toBeNull();
});
it("does not trust detail associated with another message", async () => {
  vi.stubGlobal("fetch", async (path: string, init?: RequestInit) =>
    path.includes(`/proposals/${proposalId}`)
      ? success({ ...detail(), messageId: campaignId })
      : base(path, init),
  );
  mount();
  await screen.findByText("A campaign proposal");
  tap("Review campaign proposal");
  await screen.findByRole("alert");
  expect(screen.queryByLabelText("Reviewed objective")).toBeNull();
  expect(
    screen.queryByRole("button", { name: "Save campaign draft" }),
  ).toBeNull();
});
it.each(["user", "invalid"] as const)(
  "does not inspect a %s pointer",
  async (mode) => {
    let reads = 0;
    vi.stubGlobal("fetch", async (path: string, init?: RequestInit) => {
      if (path.includes(`/proposals/${proposalId}`)) reads++;
      if (path.includes(`/threads/${threadId}/messages`))
        return success({
          items: [
            {
              id: messageId,
              sequence: 1,
              role: mode === "user" ? "user" : "assistant",
              text: "Untrusted pointer",
              intent: "general",
              requestId,
              proposalId: mode === "invalid" ? "garbage" : proposalId,
            },
          ],
          nextBeforeSequence: null,
        });
      return base(path, init);
    });
    mount();
    await screen.findByText("Untrusted pointer");
    expect(
      screen.queryByRole("button", { name: "Review campaign proposal" }),
    ).toBeNull();
    expect(reads).toBe(0);
  },
);
it("offers current audience and paged ordered angles without defaults", async () => {
  const audienceId = "30000000-0000-4000-8000-000000000001",
    a1 = "30000000-0000-4000-8000-000000000002",
    a2 = "30000000-0000-4000-8000-000000000003";
  let failPage = true;
  const writes: RequestInit[] = [];
  vi.stubGlobal("fetch", async (path: string, init?: RequestInit) => {
    if (path.includes(`/proposals/${proposalId}/accept`)) {
      writes.push(init ?? {});
      return receipt();
    }
    if (path.includes("/audiences?"))
      return success({
        items: [
          {
            id: audienceId,
            label: "Actual audience",
            version: 3,
            active: true,
          },
        ],
      });
    if (path.includes("/angles?")) {
      if (path.includes("cursor=next")) {
        if (failPage) throw Error("page failed");
        return success({
          items: [
            {
              id: a2,
              audienceId,
              name: "Second angle",
              version: 1,
              active: true,
            },
          ],
          nextCursor: null,
        });
      }
      return success({
        items: [
          { id: a1, audienceId, name: "First angle", version: 2, active: true },
        ],
        nextCursor: "next",
      });
    }
    return base(path, init);
  });
  mount();
  await inspect();
  tap("Choose current audience and angles");
  await screen.findByRole("button", { name: "Actual audience" });
  expect(screen.getByText("Selected audience: None")).toBeTruthy();
  tap("Actual audience");
  tap("Load selected audience angles");
  await screen.findByRole("button", { name: "Add angle First angle" });
  tap("Add angle First angle");
  tap("Load more angles");
  await screen.findByText(
    /Current audience and angle choices could not be read/,
  );
  failPage = false;
  tap("Retry choices");
  await screen.findByRole("button", { name: "Add angle Second angle" });
  tap("Add angle Second angle");
  tap("Save campaign draft");
  await screen.findByRole("link", { name: "Open saved campaign" });
  expect(JSON.parse(writes[0].body as string).reviewedDraft).toEqual({
    objectiveText: "Original objective",
    audienceId,
    angleIds: [a1, a2],
  });
});

it("reconciles a committed lost decision from current state without a second write", async () => {
  let committed = false;
  let writes = 0;
  vi.stubGlobal("fetch", async (path: string, init?: RequestInit) => {
    if (path.includes(`/proposals/${proposalId}/accept`)) {
      writes++;
      committed = true;
      throw Error("lost committed reply");
    }
    if (path.includes(`/proposals/${proposalId}`) && committed)
      return success({
        ...detail(),
        state: "accepted",
        version: 2,
        acceptedCampaignId: campaignId,
      });
    return base(path, init);
  });
  mount();
  await inspect();
  edit("Saved once");
  tap("Save campaign draft");
  await screen.findByRole("button", { name: "Retry exact decision" });
  tap("Reload current proposal");
  await screen.findByRole("link", { name: "Open saved campaign" });
  expect(writes).toBe(1);
  expect(
    screen.queryByRole("button", { name: "Save campaign draft" }),
  ).toBeNull();
});
it("keeps an in-flight decision serialized across hiding and reopening review", async () => {
  let writes = 0;
  let finish: ((response: Response) => void) | undefined;
  vi.stubGlobal("fetch", async (path: string, init?: RequestInit) => {
    if (path.includes(`/proposals/${proposalId}/accept`)) {
      writes++;
      return new Promise<Response>((resolve) => {
        finish = resolve;
      });
    }
    return base(path, init);
  });
  mount();
  await inspect();
  tap("Save campaign draft");
  tap("Hide review (retain edits and retry)");
  tap("Review campaign proposal");
  expect(
    (
      screen.getByRole("button", {
        name: "Sending decision…",
      }) as HTMLButtonElement
    ).disabled,
  ).toBe(true);
  expect(writes).toBe(1);
  await act(async () => finish?.(receipt()));
  await screen.findByRole("link", { name: "Open saved campaign" });
});
it("ignores an older detail read after a newer read resolves", async () => {
  let reads = 0;
  let finish: ((response: Response) => void) | undefined;
  vi.stubGlobal("fetch", async (path: string, init?: RequestInit) => {
    if (path.includes(`/proposals/${proposalId}`)) {
      reads++;
      if (reads === 2)
        return new Promise<Response>((resolve) => {
          finish = resolve;
        });
      if (reads >= 3)
        return success({
          ...detail(),
          version: 2,
          draft: { objectiveText: "New original" },
        });
    }
    return base(path, init);
  });
  mount();
  await inspect();
  edit("Retained local");
  tap("Reload current proposal"); // Loading serializes ordinary controls; hide/reopen starts the newer read.
  tap("Hide review (retain edits and retry)");
  tap("Review campaign proposal");
  await screen.findByText("New original");
  await act(async () => finish?.(success(detail())));
  expect(screen.getByText("New original")).toBeTruthy();
  expect(objective().value).toBe("Retained local");
});
it("preserves edits after initial read retry and a same-version source change requires explicit review", async () => {
  let reads = 0;
  vi.stubGlobal("fetch", async (path: string, init?: RequestInit) => {
    if (path.includes(`/proposals/${proposalId}`)) {
      reads++;
      if (reads === 1) throw Error("offline");
      if (reads >= 3)
        return success({
          ...detail(),
          draft: { objectiveText: "Changed original same version" },
        });
    }
    return base(path, init);
  });
  mount();
  await screen.findByText("A campaign proposal");
  tap("Review campaign proposal");
  await screen.findByRole("alert");
  tap("Reload current proposal");
  await screen.findByLabelText("Reviewed objective");
  edit("My local edits");
  tap("Reload current proposal");
  await screen.findByText("Changed original same version");
  expect(objective().value).toBe("My local edits");
  expect(
    (
      screen.getByRole("button", {
        name: "Save campaign draft",
      }) as HTMLButtonElement
    ).disabled,
  ).toBe(true);
});
it.each(["\u0000", "\u0085", "x".repeat(2001)])(
  "refuses invalid objective before mutation: %j",
  async (text) => {
    let writes = 0;
    vi.stubGlobal("fetch", async (path: string, init?: RequestInit) => {
      if (path.includes(`/proposals/${proposalId}/`) && init?.method === "POST")
        writes++;
      return base(path, init);
    });
    mount();
    await inspect();
    edit(text);
    tap("Save campaign draft");
    await screen.findByRole("alert");
    expect(writes).toBe(0);
    edit("Fixed\nmultiline\ttext");
    expect(objective().value).toBe("Fixed\nmultiline\ttext");
  },
);
it("removes optional source audience and all angles only on explicit removal", async () => {
  const audienceId = "30000000-0000-4000-8000-000000000001",
    angleId = "30000000-0000-4000-8000-000000000002";
  const writes: RequestInit[] = [];
  vi.stubGlobal("fetch", async (path: string, init?: RequestInit) => {
    if (path.includes(`/proposals/${proposalId}/accept`)) {
      writes.push(init ?? {});
      return receipt();
    }
    if (path.includes(`/proposals/${proposalId}`))
      return success({
        ...detail(),
        draft: { audienceId, angleIds: [angleId] },
      });
    return base(path, init);
  });
  mount();
  await inspect();
  tap("Remove audience and all selected angles");
  tap("Save campaign draft");
  await screen.findByRole("link", { name: "Open saved campaign" });
  expect(JSON.parse(writes[0].body as string)).toEqual({
    expectedVersion: 1,
    reviewedDraft: {},
  });
});

it("withdraws unavailable private content and supports a later explicitly authorized read", async () => {
  let unavailable = false;
  let reads = 0;
  vi.stubGlobal("fetch", async (path: string, init?: RequestInit) => {
    if (path.includes(`/proposals/${proposalId}`)) {
      reads++;
      if (unavailable) return failure(404);
    }
    return base(path, init);
  });
  mount();
  await inspect();
  edit("Private reviewed edits");
  unavailable = true;
  tap("Reload current proposal");
  await waitFor(() =>
    expect(screen.queryByDisplayValue("Private reviewed edits")).toBeNull(),
  );
  await screen.findByText("A campaign proposal");
  await screen.findByRole("button", { name: "Reload current proposal" });
  unavailable = false;
  tap("Reload current proposal");
  await screen.findByLabelText("Reviewed objective");
  expect(objective().value).toBe("Original objective");
  expect(reads).toBeGreaterThan(1);
});

it("a definitive first-command missing reference permits explicit current review and correction", async () => {
  let writes = 0;
  vi.stubGlobal("fetch", async (path: string, init?: RequestInit) => {
    if (path.includes(`/proposals/${proposalId}/accept`)) {
      writes++;
      if (writes === 1) return failure(404);
      return receipt();
    }
    return base(path, init);
  });
  mount();
  await inspect();
  edit("Retain after refusal");
  tap("Save campaign draft");
  await screen.findByRole("button", {
    name: "Use current proposal version with my reviewed edits",
  });
  await waitFor(() =>
    expect(
      (
        screen.getByRole("button", {
          name: "Reload current proposal",
        }) as HTMLButtonElement
      ).disabled,
    ).toBe(false),
  );
  tap("Reload current proposal");
  await waitFor(() =>
    expect(
      (
        screen.getByRole("button", {
          name: "Use current proposal version with my reviewed edits",
        }) as HTMLButtonElement
      ).disabled,
    ).toBe(false),
  );
  expect(objective().value).toBe("Retain after refusal");
  tap("Use current proposal version with my reviewed edits");
  edit("Corrected draft");
  tap("Save campaign draft");
  await screen.findByRole("link", { name: "Open saved campaign" });
  expect(writes).toBe(2);
});
it("a missing reference on later exact retry never releases an earlier unknown decision", async () => {
  const writes: RequestInit[] = [];
  vi.stubGlobal("fetch", async (path: string, init?: RequestInit) => {
    if (path.includes(`/proposals/${proposalId}/accept`)) {
      writes.push(init ?? {});
      if (writes.length === 1) throw Error("lost");
      return failure(404);
    }
    return base(path, init);
  });
  mount();
  await inspect();
  tap("Save campaign draft");
  await screen.findByRole("button", { name: "Retry exact decision" });
  tap("Retry exact decision");
  await screen.findByLabelText("Reviewed objective");
  await screen.findByRole("button", { name: "Retry exact decision" });
  expect(objective().disabled).toBe(true);
  expect(writes).toHaveLength(2);
  expect(writes[1].body).toBe(writes[0].body);
  expect(
    screen.queryByRole("button", { name: "Save campaign draft" }),
  ).toBeNull();
});

it("does not apply a late acknowledgement after authority departure and return", async () => {
  let changed = false,
    committed = false;
  let finish: ((response: Response) => void) | undefined;
  let writes = 0;
  vi.stubGlobal("fetch", async (path: string, init?: RequestInit) => {
    if (path === "/api/identity/bootstrap" && changed)
      return bootstrap({ ...owner, role: "member" });
    if (path.includes(`/proposals/${proposalId}/accept`)) {
      writes++;
      return new Promise<Response>((resolve) => {
        finish = resolve;
      });
    }
    if (path.includes(`/proposals/${proposalId}`) && committed)
      return success({
        ...detail(),
        state: "accepted",
        version: 2,
        acceptedCampaignId: campaignId,
      });
    return base(path, init);
  });
  mount();
  await inspect();
  edit("Do not resurrect this private review");
  tap("Save campaign draft");
  changed = true;
  await act(async () => {
    window.dispatchEvent(new Event("focus"));
  });
  await screen.findByText("A campaign proposal");
  committed = true;
  await act(async () => finish?.(receipt()));
  expect(
    screen.queryByRole("link", { name: "Open saved campaign" }),
  ).toBeNull();
  changed = false;
  await act(async () => {
    window.dispatchEvent(new Event("focus"));
  });
  await screen.findByText("A campaign proposal");
  expect(
    screen.queryByRole("link", { name: "Open saved campaign" }),
  ).toBeNull();
  expect(
    screen.queryByDisplayValue("Do not resurrect this private review"),
  ).toBeNull();
  tap("Review campaign proposal");
  await screen.findByRole("link", { name: "Open saved campaign" });
  expect(writes).toBe(1);
});
it("restores only the exact locked reviewed fields after access is explicitly re-established", async () => {
  let unavailable = false;
  const writes: RequestInit[] = [];
  vi.stubGlobal("fetch", async (path: string, init?: RequestInit) => {
    if (path.includes(`/proposals/${proposalId}/accept`)) {
      writes.push(init ?? {});
      throw Error("lost");
    }
    if (path.includes(`/proposals/${proposalId}`) && unavailable)
      return failure(404);
    return base(path, init);
  });
  mount();
  await inspect();
  edit("Exact reviewed command");
  tap("Save campaign draft");
  await screen.findByRole("button", { name: "Retry exact decision" });
  unavailable = true;
  tap("Reload current proposal");
  await waitFor(() =>
    expect(screen.queryByDisplayValue("Exact reviewed command")).toBeNull(),
  );
  await screen.findByRole("button", { name: "Reload current proposal" });
  unavailable = false;
  tap("Reload current proposal");
  await screen.findByLabelText("Reviewed objective");
  expect(objective().value).toBe("Exact reviewed command");
  expect(objective().disabled).toBe(true);
  expect(writes).toHaveLength(1);
});

it.each([404, 503])(
  "ignores an older %s after loading choices for the new audience",
  async (status) => {
    const audienceA = "30000000-0000-4000-8000-000000000001",
      audienceB = "30000000-0000-4000-8000-000000000002",
      angleB = "30000000-0000-4000-8000-000000000003";
    let completeA!: (value: Response) => void;
    const writes: RequestInit[] = [];
    vi.stubGlobal("fetch", async (path: string, init?: RequestInit) => {
      if (init?.method && path.includes("/proposals/")) writes.push(init);
      if (path.includes("/audiences?"))
        return success({
          items: [
            { id: audienceA, label: "Audience A", version: 1, active: true },
            { id: audienceB, label: "Audience B", version: 1, active: true },
          ],
        });
      if (path.includes("/angles?"))
        return path.includes(audienceA)
          ? new Promise<Response>((resolve) => {
              completeA = resolve;
            })
          : success({
              items: [
                {
                  id: angleB,
                  audienceId: audienceB,
                  name: "Verified B angle",
                  version: 1,
                  active: true,
                },
              ],
              nextCursor: null,
            });
      if (path.includes(`/proposals/${proposalId}`))
        return success({
          ...detail(),
          draft: { objectiveText: "Original objective", audienceId: audienceA },
        });
      return base(path, init);
    });
    mount();
    await inspect();
    edit("My retained draft");
    tap("Choose current audience and angles");
    await waitFor(() => expect(completeA).toBeTypeOf("function"));
    tap("Remove audience and all selected angles");
    tap("Choose current audience and angles");
    await screen.findByRole("button", { name: "Audience B" });
    tap("Audience B");
    tap("Load selected audience angles");
    await screen.findByRole("button", { name: "Add angle Verified B angle" });
    await act(async () =>
      completeA(
        status === 404
          ? failure(404)
          : Response.json(
              {
                error: { code: "PROVIDER_UNAVAILABLE", message: "Unavailable" },
              },
              { status: 503 },
            ),
      ),
    );
    expect(objective()).toHaveProperty("value", "My retained draft");
    expect(screen.getByText(`Selected audience: ${audienceB}`)).toBeTruthy();
    expect(writes).toHaveLength(0);
    expect(
      screen.getByRole("button", { name: "Add angle Verified B angle" }),
    ).toHaveProperty("disabled", false);
  },
);

it("does not request angles for a discarded audience when its options arrive late", async () => {
  const audienceId = "30000000-0000-4000-8000-000000000001";
  let reply!: (value: Response) => void;
  const requests: string[] = [];
  vi.stubGlobal("fetch", async (path: string, init?: RequestInit) => {
    if (path.includes("/audiences?"))
      return new Promise<Response>((resolve) => {
        reply = resolve;
      });
    if (path.includes("/angles?")) requests.push(path);
    if (path.includes(`/proposals/${proposalId}`))
      return success({
        ...detail(),
        draft: { objectiveText: "Original objective", audienceId },
      });
    return base(path, init);
  });
  mount();
  await inspect();
  edit("My retained draft");
  tap("Choose current audience and angles");
  await waitFor(() => expect(reply).toBeTypeOf("function"));
  tap("Remove audience and all selected angles");
  await act(async () =>
    reply(
      success({
        items: [
          {
            id: audienceId,
            label: "Previous audience",
            version: 1,
            active: true,
          },
        ],
      }),
    ),
  );
  expect(requests).toEqual([]);
  expect(objective()).toHaveProperty("value", "My retained draft");
  expect(
    screen.queryByRole("button", { name: "Previous audience" }),
  ).toBeNull();
});

const numbered = (prefix: string, index: number) =>
  `${prefix}-0000-4000-8000-${String(index + 1).padStart(12, "0")}`;
function HistoryReviews() {
  const identity = useWorkspace();
  const host = useWorkspaceChatRecoveryHost(
    identity,
    `/home/planning/${threadId}`,
  );
  return (
    <WorkspaceChatRecoveryProvider store={host}>
      {Array.from({ length: 51 }, (_, index) => (
        <CampaignProposalReview
          key={numbered("20000000", index)}
          proposalId={numbered("20000000", index)}
          threadId={threadId}
          requestId={numbered("40000000", index)}
          messageId={numbered("50000000", index)}
        />
      ))}
    </WorkspaceChatRecoveryProvider>
  );
}
it.each([49, 50])(
  "can inspect after %s settled reviews are hidden",
  async (count) => {
    let reads = 0;
    const writes: RequestInit[] = [];
    vi.stubGlobal("fetch", async (path: string, init?: RequestInit) => {
      if (path.includes("/proposals/")) {
        if (init?.method) writes.push(init);
        reads++;
        const id = path.split("/proposals/")[1].split("?")[0];
        const index = Number(id.slice(-12)) - 1;
        return success({
          id,
          threadId,
          requestId: numbered("40000000", index),
          messageId: numbered("50000000", index),
          state: "rejected",
          version: 2,
          draft: {},
          acceptedCampaignId: null,
        });
      }
      return base(path, init);
    });
    render(
      <WorkspaceProvider>
        <HistoryReviews />
      </WorkspaceProvider>,
    );
    await waitFor(() =>
      expect(
        screen.getAllByRole("button", { name: "Review campaign proposal" }),
      ).toHaveLength(51),
    );
    const buttons = screen.getAllByRole("button", {
      name: "Review campaign proposal",
    });
    for (let index = 0; index < count; index++) {
      fireEvent.click(buttons[index]);
      await screen.findByText(
        "Proposal rejected. No campaign draft was created by this decision.",
      );
      tap("Hide review (retain edits and retry)");
    }
    expect(reads).toBe(count);
    expect(writes).toHaveLength(0);
    fireEvent.click(buttons[count]);
    await waitFor(() => expect(reads).toBe(count + 1));
    await screen.findByText(
      "Proposal rejected. No campaign draft was created by this decision.",
    );
    expect(writes).toHaveLength(0);
  },
  30000,
);
