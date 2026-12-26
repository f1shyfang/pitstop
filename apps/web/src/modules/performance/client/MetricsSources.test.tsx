// @vitest-environment jsdom
import {
  act,
  cleanup,
  fireEvent,
  render,
  screen,
  waitFor,
} from "@testing-library/react";
import { StrictMode } from "react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import {
  useWorkspace as useIdentityWorkspace,
  WorkspaceProvider,
} from "@/components/providers/workspace-provider";
import { MetricsSources } from "./MetricsSources";

const fixture = vi.hoisted(() => ({
  sessionId: "session-a",
  realApi: false,
  realWorkspace: false,
  signedIn: true,
  workspace: {
    actor: { id: "actor-a" },
    status: "ready",
    selectedWorkspace: { id: "a", role: "owner" },
    generation: 1,
  },
  request: vi.fn(),
}));
vi.mock("@/components/providers/workspace-provider", async (original) => {
  const actual =
    await original<
      typeof import("@/components/providers/workspace-provider")
    >();
  return {
    ...actual,
    useWorkspace: () => {
      const read = fixture.realWorkspace
        ? actual.useWorkspace
        : () =>
            Object.assign(fixture.workspace, {
              current: () => fixture.workspace,
            });
      return read();
    },
  };
});
vi.mock("@clerk/nextjs", () => ({
  useAuth: () => ({
    isLoaded: true,
    isSignedIn: fixture.signedIn,
    sessionId: fixture.sessionId,
    userId: "clerk-a",
  }),
  useClerk: () => ({ signOut: vi.fn() }),
}));
vi.mock("./api", async (original) => {
  const actual = await original<typeof import("./api")>();
  return {
    ...actual,
    usePerformanceRequest: (denial?: "resource-denied") => {
      const read = fixture.realApi
        ? actual.usePerformanceRequest
        : () => fixture.request;
      return read(denial);
    },
  };
});
const source = {
  source_id: "10000000-0000-4000-8000-000000000001",
  provider: "youtube",
  upstream_account_id: "20000000-0000-4000-8000-000000000001",
  state: "active",
  configuration_revision: 1,
  configured: true,
};
const option = {
  accountId: "20000000-0000-4000-8000-000000000001",
  provider: "youtube",
  label: "My channel",
  state: "connected",
};
let caseSequence = 0;
beforeEach(() => {
  fixture.sessionId = `session-${++caseSequence}`;
  fixture.realWorkspace = false;
  fixture.signedIn = true;
  fixture.realApi = false;
  fixture.workspace = {
    actor: { id: "actor-a" },
    status: "ready",
    selectedWorkspace: { id: "a", role: "owner" },
    generation: 1,
  };
  fixture.request
    .mockReset()
    .mockImplementation(async (path: string) =>
      path.includes("source-options")
        ? { items: [option], nextCursor: null }
        : { items: [source], nextCursor: null },
    );
});
afterEach(() => {
  cleanup();
  vi.unstubAllGlobals();
});
function pending<T>() {
  let resolve!: (value: T) => void;
  const promise = new Promise<T>((done) => {
    resolve = done;
  });
  return { resolve, promise };
}
describe("configured Analytics account controls", () => {
  it("submits only the real account selector and an idempotency key", async () => {
    render(<MetricsSources />);
    await screen.findByRole("option", { name: "My channel · connected" });
    fireEvent.change(screen.getByLabelText("Connected account"), {
      target: { value: option.accountId },
    });
    fireEvent.click(
      screen.getByRole("button", { name: "Configure Analytics" }),
    );
    await waitFor(() =>
      expect(fixture.request).toHaveBeenCalledWith(
        "/api/workspaces/:workspaceId/performance/sources",
        expect.objectContaining({
          method: "POST",
          body: JSON.stringify({
            provider: "youtube",
            upstreamAccountId: option.accountId,
          }),
          headers: { "Idempotency-Key": expect.any(String) },
        }),
      ),
    );
  });
  it("allows actual owner to disable using the rendered revision", async () => {
    render(<MetricsSources />);
    fireEvent.click(
      await screen.findByRole("button", { name: "Disable source" }),
    );
    await waitFor(() =>
      expect(fixture.request).toHaveBeenCalledWith(
        "/api/workspaces/:workspaceId/performance/sources/10000000-0000-4000-8000-000000000001/configuration",
        expect.objectContaining({
          method: "PUT",
          body: JSON.stringify({
            state: "disabled",
            expectedCurrentRevision: 1,
          }),
        }),
      ),
    );
  });
  it("members inspect source status without account choices or mutation controls", async () => {
    fixture.workspace.selectedWorkspace.role = "member";
    render(<MetricsSources />);
    await screen.findByText(/youtube.*active/);
    expect(
      screen.queryByRole("button", { name: "Configure Analytics" }),
    ).toBeNull();
    expect(
      screen.queryByRole("button", { name: "Verify configuration" }),
    ).toBeNull();
    expect(screen.queryByRole("button", { name: "Disable source" })).toBeNull();
    expect(
      screen.getByRole("button", { name: "Refresh sources" }),
    ).toBeTruthy();
    expect(fixture.request.mock.calls.every(([, init]) => !init?.method)).toBe(
      true,
    );
    expect(fixture.request).not.toHaveBeenCalledWith(
      expect.stringContaining("source-options"),
      expect.anything(),
    );
  });
  it("explicitly refreshes Meta metadata even when Advertising write setup is unavailable", async () => {
    fixture.request.mockImplementation(async (path: string) =>
      path.includes("source-options")
        ? {
            items: path.includes("provider=meta")
              ? [
                  {
                    ...option,
                    provider: "meta",
                    state: "unavailable",
                    label: "Read-only ad account",
                  },
                ]
              : [option],
            nextCursor: null,
          }
        : { items: [source], nextCursor: null },
    );
    render(<MetricsSources />);
    fireEvent.change(screen.getByLabelText("Provider"), {
      target: { value: "meta" },
    });
    await screen.findByRole("option", {
      name: "Read-only ad account · unavailable",
    });
    fireEvent.change(screen.getByLabelText("Connected account"), {
      target: { value: option.accountId },
    });
    fireEvent.click(
      screen.getByRole("button", { name: "Refresh Meta account metadata" }),
    );
    await waitFor(() =>
      expect(fixture.request).toHaveBeenCalledWith(
        "/api/advertising/:workspaceId/accounts/20000000-0000-4000-8000-000000000001/metrics-metadata",
        { method: "POST", body: "{}" },
      ),
    );
  });
  it("drops delayed provider choices and previous workspace source data", async () => {
    const old = pending<{ items: (typeof option)[]; nextCursor: null }>();
    fixture.request.mockImplementation(async (path: string) =>
      path.includes("provider=youtube")
        ? old.promise
        : path.includes("source-options")
          ? { items: [], nextCursor: null }
          : { items: [], nextCursor: null },
    );
    const view = render(<MetricsSources />);
    fireEvent.change(screen.getByLabelText("Provider"), {
      target: { value: "meta" },
    });
    await act(async () => old.resolve({ items: [option], nextCursor: null }));
    expect(
      screen.queryByRole("option", { name: "My channel · connected" }),
    ).toBeNull();
    const delayed = pending<{ items: (typeof source)[]; nextCursor: null }>();
    fixture.request.mockImplementation(async (path: string) =>
      path.endsWith("/sources")
        ? delayed.promise
        : { items: [], nextCursor: null },
    );
    fixture.workspace = {
      ...fixture.workspace,
      generation: 2,
      selectedWorkspace: { id: "b", role: "member" },
    };
    view.rerender(<MetricsSources />);
    fixture.workspace = {
      ...fixture.workspace,
      generation: 3,
      selectedWorkspace: { id: "c", role: "member" },
    };
    fixture.request.mockResolvedValue({ items: [], nextCursor: null });
    view.rerender(<MetricsSources />);
    await act(async () =>
      delayed.resolve({ items: [source], nextCursor: null }),
    );
    expect(screen.queryByText(/youtube.*active/)).toBeNull();
  });
  it("loads the next bounded source page without dropping existing source controls", async () => {
    fixture.workspace.selectedWorkspace.role = "member";
    const cursor = "00000000-0000-4000-8000-000000000001";
    fixture.request.mockImplementation(async (path: string) =>
      path.includes("?cursor=")
        ? {
            items: [
              {
                ...source,
                source_id: "10000000-0000-4000-8000-000000000002",
                provider: "meta",
                state: "disabled",
              },
            ],
            nextCursor: null,
          }
        : { items: [source], nextCursor: cursor },
    );
    render(<MetricsSources />);
    fireEvent.click(
      await screen.findByRole("button", { name: "More sources" }),
    );
    await screen.findByText(/meta.*disabled/);
    expect(screen.getByText(/youtube.*active/)).toBeTruthy();
    expect(screen.queryByRole("button", { name: "More sources" })).toBeNull();
  });
});

describe("source command recovery", () => {
  const page = (items: unknown[], nextCursor: string | null = null) => ({
    items,
    nextCursor,
  });
  const writes = () =>
    fixture.request.mock.calls.filter(([, init]) =>
      ["POST", "PUT"].includes(init?.method),
    );
  const receipt = (state = "disabled", revision = 2) => ({
    sourceId: source.source_id,
    configurationRevision: revision,
    state,
  });
  const click = async (name: string) => {
    await act(async () =>
      fireEvent.click(screen.getByRole("button", { name })),
    );
  };
  function setup(pages: unknown[], responses: unknown[]) {
    let reads = 0,
      commands = 0;
    fixture.request.mockImplementation(
      async (path: string, init?: RequestInit) => {
        if (init?.method) {
          const result = responses[commands++];
          if (result instanceof Error) throw result;
          return result;
        }
        if (path.includes("source-options")) return page([option]);
        const result = pages[reads++];
        if (result instanceof Error) throw result;
        return result;
      },
    );
    return render(<MetricsSources />);
  }
  it.each(["lost", "503", "AbortError"])(
    "retries the exact disabled command after %s",
    async (mode) => {
      const error =
        mode === "AbortError"
          ? Object.assign(Error("Read interrupted"), { name: "AbortError" })
          : Object.assign(Error("Reply lost"), {
              status: mode === "503" ? 503 : 0,
            });
      setup(
        [
          page([source]),
          page([{ ...source, state: "disabled", configuration_revision: 2 }]),
        ],
        [error, receipt()],
      );
      await screen.findByRole("button", { name: "Disable source" });
      await click("Disable source");
      await click("Retry original source command");
      expect(writes()).toHaveLength(2);
      expect(writes()[1]).toEqual(writes()[0]);
      expect(writes()[0][0]).toBe(
        `/api/workspaces/:workspaceId/performance/sources/${source.source_id}/configuration`,
      );
      expect(JSON.parse(writes()[0][1].body)).toEqual({
        state: "disabled",
        expectedCurrentRevision: 1,
      });
      expect(
        screen.getByText(/Current source is disabled at revision 2/),
      ).toBeTruthy();
    },
  );
  it("retains acknowledged receipt after a failed read without another write", async () => {
    setup(
      [
        page([source]),
        Error("Read failed"),
        page([{ ...source, state: "disabled", configuration_revision: 2 }]),
      ],
      [receipt()],
    );
    await screen.findByRole("button", { name: "Disable source" });
    await click("Disable source");
    expect(screen.getByText(/Original source command completed/)).toBeTruthy();
    expect(screen.queryByText(/Current source is disabled/)).toBeNull();
    await click("Refresh sources");
    expect(writes()).toHaveLength(1);
    expect(
      screen.getByText(/Current source is disabled at revision 2/),
    ).toBeTruthy();
  });
  it("requires explicit conflict review before using the newly read revision", async () => {
    setup(
      [
        page([source]),
        page([{ ...source, configuration_revision: 3 }]),
        page([{ ...source, state: "disabled", configuration_revision: 4 }]),
      ],
      [
        Object.assign(Error("Source changed"), { status: 409 }),
        receipt("disabled", 4),
      ],
    );
    await screen.findByRole("button", { name: "Disable source" });
    await click("Disable source");
    expect(
      screen.queryByRole("button", { name: "Retry original source command" }),
    ).toBeNull();
    await click("Refresh sources");
    expect(writes()).toHaveLength(1);
    expect(
      screen.getByRole("button", { name: "Disable source" }),
    ).toHaveProperty("disabled", true);
    await click("Complete source review");
    await click("Disable source");
    expect(JSON.parse(writes()[1][1].body).expectedCurrentRevision).toBe(3);
    expect(writes()[1][1].headers).not.toEqual(writes()[0][1].headers);
  });
  it.each(["missing", "partial", "failure", "older"])(
    "preserves exact retry and revision floor across %s read",
    async (mode) => {
      const middle =
        mode === "missing"
          ? page([])
          : mode === "partial"
            ? page([], "00000000-0000-4000-8000-000000000001")
            : mode === "failure"
              ? Error("Read failed")
              : page([{ ...source, configuration_revision: 0 }]);
      setup(
        [
          page([source]),
          middle,
          page([{ ...source, state: "active", configuration_revision: 3 }]),
        ],
        [Error("Lost"), receipt()],
      );
      await screen.findByRole("button", { name: "Disable source" });
      await click("Disable source");
      await click("Refresh sources");
      expect(
        screen.getByRole("button", { name: "Retry original source command" }),
      ).toBeTruthy();
      await click("Retry original source command");
      expect(writes()[1]).toEqual(writes()[0]);
      expect(
        screen.getByText(/Current source is active at revision 3/),
      ).toBeTruthy();
      expect(
        screen.queryByText(
          "Source disabled. Current metrics and coverage retired.",
        ),
      ).toBeNull();
    },
  );
  it("keeps later-page source unverified until deliberate continuation", async () => {
    const cursor = "00000000-0000-4000-8000-000000000001";
    setup(
      [
        page([source]),
        page([], cursor),
        page([{ ...source, state: "disabled", configuration_revision: 2 }]),
      ],
      [receipt()],
    );
    await screen.findByRole("button", { name: "Disable source" });
    await click("Disable source");
    expect(
      screen.getByRole("button", { name: "Complete source review" }),
    ).toHaveProperty("disabled", true);
    await click("More sources");
    expect(
      screen.getByText(/Current source is disabled at revision 2/),
    ).toBeTruthy();
    expect(writes()).toHaveLength(1);
  });
  it.each(["held", "failed"])(
    "distinguishes %s initial read from an empty list",
    async (mode) => {
      const held = pending<unknown>();
      setup([mode === "held" ? held.promise : Error("Unavailable")], []);
      await act(async () => {});
      expect(
        screen.queryByText(/No Analytics source is configured/),
      ).toBeNull();
      fireEvent.change(screen.getByLabelText("Connected account"), {
        target: { value: option.accountId },
      });
      expect(
        screen.getByRole("button", { name: "Configure Analytics" }),
      ).toHaveProperty("disabled", true);
    },
  );
  it.each([
    "actor",
    "workspace",
    "session",
    "generation",
    "role",
    "signout",
    "offline",
    "unmount",
  ])("discards late command after %s replacement", async (change) => {
    const held = pending<unknown>();
    const view = setup([page([source]), page([])], [held.promise]);
    await screen.findByRole("button", { name: "Disable source" });
    await click("Disable source");
    if (change === "unmount") view.unmount();
    else {
      if (change === "actor") fixture.workspace.actor.id = "actor-b";
      if (change === "workspace") fixture.workspace.selectedWorkspace.id = "b";
      if (change === "session") fixture.sessionId = "session-b";
      if (change === "generation") fixture.workspace.generation++;
      if (change === "role")
        fixture.workspace.selectedWorkspace.role = "member";
      if (change === "signout") fixture.workspace.status = "signed_out";
      if (change === "offline") fixture.workspace.status = "error";
      view.rerender(<MetricsSources />);
    }
    await act(async () => held.resolve(receipt()));
    expect(
      screen.queryByRole("region", { name: "Source command recovery" }),
    ).toBeNull();
    expect(writes()).toHaveLength(1);
  });
  it("withdraws pre-command rows and cursor after an uncertain response", async () => {
    setup(
      [page([source], "00000000-0000-4000-8000-000000000001")],
      [Error("Reply lost")],
    );
    await screen.findByRole("button", { name: "Disable source" });
    await click("Disable source");
    expect(screen.queryByRole("button", { name: "More sources" })).toBeNull();
    expect(
      screen.queryByText(/Current source is active at revision 1/),
    ).toBeNull();
    expect(screen.queryByText(/youtube.*active/)).toBeNull();
  });

  it.each(["lower", "contradictory"])(
    "keeps independently verified revision after a %s reset",
    async (mode) => {
      setup(
        [
          page([source]),
          page([{ ...source, state: "disabled", configuration_revision: 2 }]),
          page([
            {
              ...source,
              state: "active",
              configuration_revision: mode === "lower" ? 1 : 2,
            },
          ]),
        ],
        [receipt()],
      );
      await screen.findByRole("button", { name: "Disable source" });
      await click("Disable source");
      await click("Complete source review");
      await click("Refresh sources");
      expect(screen.getByRole("alert").textContent).toContain(
        "Source state changed",
      );
      expect(
        screen.queryByRole("button", { name: "Disable source" }),
      ).toBeNull();
      expect(writes()).toHaveLength(1);
    },
  );
  it("retains a failed partial page for deliberate retry without losing the original receipt", async () => {
    const cursor = "00000000-0000-4000-8000-000000000001";
    setup(
      [
        page([source]),
        page([], cursor),
        Error("Next page unavailable"),
        page([{ ...source, state: "disabled", configuration_revision: 2 }]),
      ],
      [receipt()],
    );
    await screen.findByRole("button", { name: "Disable source" });
    await click("Disable source");
    await click("More sources");
    expect(screen.getByText("Next page unavailable")).toBeTruthy();
    expect(
      screen.getByRole("button", { name: "Complete source review" }),
    ).toHaveProperty("disabled", true);
    await click("More sources");
    expect(
      screen.getByText(/Current source is disabled at revision 2/),
    ).toBeTruthy();
    expect(writes()).toHaveLength(1);
  });
  it.each([
    {},
    receipt("active"),
    receipt("disabled", 3),
    { ...receipt(), sourceId: option.accountId },
  ])("keeps exact recovery for an unusable receipt %j", async (ack) => {
    setup(
      [
        page([source]),
        page([{ ...source, state: "disabled", configuration_revision: 2 }]),
      ],
      [ack, receipt()],
    );
    await screen.findByRole("button", { name: "Disable source" });
    await click("Disable source");
    expect(screen.queryByText(/Original source command completed/)).toBeNull();
    await click("Retry original source command");
    expect(writes()[1]).toEqual(writes()[0]);
  });
  it("disables legacy revision zero despite unavailable account choices", async () => {
    setup(
      [
        page([{ ...source, configured: false, configuration_revision: 0 }]),
        page([
          {
            ...source,
            configured: false,
            state: "disabled",
            configuration_revision: 1,
          },
        ]),
      ],
      [receipt("disabled", 1)],
    );
    const original = fixture.request.getMockImplementation();
    if (!original) throw Error("Missing fixture");
    fixture.request.mockImplementation((path: string, init?: RequestInit) =>
      path.includes("source-options")
        ? Promise.reject(Error("Analytics unavailable"))
        : original(path, init),
    );
    await screen.findByRole("button", { name: "Disable source" });
    await click("Disable source");
    expect(JSON.parse(writes()[0][1].body)).toEqual({
      state: "disabled",
      expectedCurrentRevision: 0,
    });
    expect(
      screen.getByText(/Current source is disabled at revision 1/),
    ).toBeTruthy();
  });
  it("replays the exact create selector with its key and preserves the explicit account", async () => {
    setup(
      [page([]), page([source])],
      [Error("Lost create reply"), receipt("active", 1)],
    );
    await screen.findByRole("option", { name: "My channel · connected" });
    fireEvent.change(screen.getByLabelText("Connected account"), {
      target: { value: option.accountId },
    });
    await click("Configure Analytics");
    expect(screen.getByLabelText("Provider")).toHaveProperty("disabled", true);
    expect(screen.getByLabelText("Connected account")).toHaveProperty(
      "value",
      option.accountId,
    );
    await click("Retry original source command");
    expect(writes()).toHaveLength(2);
    expect(writes()[1]).toEqual(writes()[0]);
    expect(writes()[0][0]).toBe(
      "/api/workspaces/:workspaceId/performance/sources",
    );
    expect(JSON.parse(writes()[0][1].body)).toEqual({
      provider: "youtube",
      upstreamAccountId: option.accountId,
    });
    expect(
      screen.getByText(/Current source is active at revision 1/),
    ).toBeTruthy();
  });
  it("remounts into authoritative state without inferring or replaying a lost command", async () => {
    const view = setup(
      [
        page([source]),
        page([{ ...source, state: "disabled", configuration_revision: 2 }]),
      ],
      [Error("Lost")],
    );
    await screen.findByRole("button", { name: "Disable source" });
    await click("Disable source");
    view.unmount();
    render(<MetricsSources />);
    await screen.findByText(/youtube.*disabled.*revision 2/);
    expect(
      screen.queryByRole("region", { name: "Source command recovery" }),
    ).toBeNull();
    expect(writes()).toHaveLength(1);
  });
  it("does not duplicate a held current read or restore a superseded scope", async () => {
    const held = pending<unknown>();
    const view = setup([page([source]), held.promise, page([])], []);
    await screen.findByRole("button", { name: "Disable source" });
    await click("Refresh sources");
    await click("Refresh sources");
    const reads = fixture.request.mock.calls.filter(([path]) =>
      path.endsWith("/sources"),
    );
    expect(reads).toHaveLength(2);
    fixture.workspace.actor.id = "actor-b";
    view.rerender(<MetricsSources />);
    await act(async () => held.resolve(page([source])));
    expect(screen.queryByText(/youtube.*active/)).toBeNull();
    expect(writes()).toHaveLength(0);
  });
  it("uses the genuine workspace API path, envelope and original key on recovery", async () => {
    fixture.realApi = true;
    fixture.realWorkspace = true;
    let deleted = false,
      attempts = 0;
    const calls: { path: string; init: RequestInit }[] = [];
    vi.stubGlobal("fetch", async (path: string, init: RequestInit) => {
      calls.push({ path, init });
      if (path === "/api/identity/bootstrap")
        return Response.json({
          data: {
            actor: {
              id: "actor-a",
              displayName: "Owner",
              imageUrl: null,
              email: null,
              timezone: "UTC",
              region: null,
            },
            workspaces: [
              {
                id: "a",
                name: "Current",
                role: "owner",
                joinedAt: "2025-01-01T00:00:00.000Z",
              },
            ],
            selectedWorkspaceId: "a",
            preferenceVersion: 1,
            nextWorkspaceCursor: null,
          },
        });
      if (init.method === "PUT") {
        deleted = true;
        if (++attempts === 1) throw Error("Reply lost");
        return new Response(JSON.stringify({ data: receipt() }), {
          status: 200,
        });
      }
      const data = path.includes("source-options")
        ? page([option])
        : page([
            {
              ...source,
              ...(deleted
                ? { state: "disabled", configuration_revision: 2 }
                : {}),
            },
          ]);
      return new Response(JSON.stringify({ data }), { status: 200 });
    });
    render(
      <WorkspaceProvider>
        <MetricsSources />
      </WorkspaceProvider>,
    );
    await screen.findByRole("button", { name: "Disable source" });
    await click("Disable source");
    await click("Retry original source command");
    expect(
      screen.getByText(/Current source is disabled at revision 2/),
    ).toBeTruthy();
    const commands = calls.filter((call) => call.init.method === "PUT");
    expect(commands).toHaveLength(2);
    expect(commands[0].path).toBe(
      `/api/workspaces/a/performance/sources/${source.source_id}/configuration`,
    );
    expect(commands[1].init.body).toBe(commands[0].init.body);
    expect(commands[1].init.headers).toEqual(commands[0].init.headers);
  });
  it("retains an acknowledged minimum revision after complete absence and review", async () => {
    setup([page([source]), page([]), page([source])], [receipt()]);
    await screen.findByRole("button", { name: "Disable source" });
    await click("Disable source");
    await click("Complete source review");
    await click("Refresh sources");
    expect(screen.getByRole("alert").textContent).toContain(
      "Source state changed",
    );
    expect(screen.queryByRole("button", { name: "Disable source" })).toBeNull();
  });
  it("does not certify a create receipt whose source belongs to a different selector", async () => {
    setup(
      [
        page([]),
        page([
          {
            ...source,
            upstream_account_id: "20000000-0000-4000-8000-000000000002",
          },
        ]),
        page([source]),
      ],
      [receipt("active", 1), receipt("active", 1)],
    );
    await screen.findByRole("option", { name: "My channel · connected" });
    fireEvent.change(screen.getByLabelText("Connected account"), {
      target: { value: option.accountId },
    });
    await click("Configure Analytics");
    expect(screen.queryByText(/Current source is active/)).toBeNull();
    expect(screen.queryByText(/Original source command completed/)).toBeNull();
    await click("Retry original source command");
    expect(writes()[1]).toEqual(writes()[0]);
    expect(
      screen.getByText(/Current source is active at revision 1/),
    ).toBeTruthy();
  });
});

function Mounted() {
  const workspace = useIdentityWorkspace();
  return (
    <>
      <output aria-label="Current role">
        {workspace.selectedWorkspace?.role}
      </output>
      <output aria-label="Current workspace">
        {workspace.selectedWorkspace?.id}
      </output>
      <button type="button" onClick={() => void workspace.refresh()}>
        Recheck membership
      </button>
      <MetricsSources key={workspace.generation} />
    </>
  );
}

describe("real source lifecycle rechecks", () => {
  const wid = "30000000-0000-4000-8000-000000000001",
    actorId = "30000000-0000-4000-8000-000000000002";
  const metaId = "20000000-0000-4000-8000-000000000002";
  const page = (items: unknown[] = [], nextCursor: string | null = null) => ({
    items,
    nextCursor,
  });
  const ok = (data: unknown) => Response.json({ data });
  const failure = (status: number, code: string, message: string) =>
    Response.json({ error: { code, message } }, { status });
  const setupMessage =
    "Verified Analytics account configuration is unavailable. Reconnect the account or refresh its metadata.";
  const unavailable = () => failure(503, "PROVIDER_UNAVAILABLE", setupMessage);
  function bootstrap(role = "owner", workspaceId = wid) {
    return {
      actor: {
        id: actorId,
        displayName: "Owner",
        imageUrl: null,
        email: null,
        timezone: "UTC",
        region: null,
      },
      workspaces: [
        {
          id: workspaceId,
          name: "Current workspace",
          role,
          joinedAt: "2025-01-01T00:00:00.000Z",
        },
      ],
      selectedWorkspaceId: workspaceId,
      preferenceVersion: 1,
      nextWorkspaceCursor: null,
    };
  }
  async function mount(
    plan: {
      strict?: boolean;
      role?: string;
      metadata?: () => Response;
      write?: () => Response | Promise<Response>;
      options?: (path: string) => Response | Promise<Response>;
      read?: () => Response | Promise<Response>;
    } = {},
  ) {
    fixture.realWorkspace = true;
    fixture.realApi = true;
    let current = bootstrap(plan.role);
    const calls: { path: string; init: RequestInit }[] = [];
    vi.stubGlobal("fetch", async (path: string, init: RequestInit) => {
      calls.push({ path, init });
      if (path === "/api/identity/bootstrap") return ok(current);
      if (path.includes("source-options"))
        return plan.options ? plan.options(path) : ok(page([option]));
      if (path.includes("/metrics-metadata"))
        return (
          plan.metadata?.() ??
          ok({
            accountId: metaId,
            accountRevision: 3,
            availability: "available",
            verifiedAt: "2026-12-16T19:00:00.000Z",
          })
        );
      if (path.includes("performance/sources"))
        return init.method
          ? plan.write
            ? plan.write()
            : ok({
                sourceId: source.source_id,
                configurationRevision: 2,
                state: "disabled",
              })
          : plan.read
            ? plan.read()
            : ok(page([source]));
      throw Error("Unexpected controlled request");
    });
    const view = render(
      plan.strict ? (
        <StrictMode>
          <WorkspaceProvider>
            <Mounted />
          </WorkspaceProvider>
        </StrictMode>
      ) : (
        <WorkspaceProvider>
          <Mounted />
        </WorkspaceProvider>
      ),
    );
    await act(async () => {});
    return {
      view,
      calls,
      change: (role: string, workspaceId = wid) => {
        current = bootstrap(role, workspaceId);
      },
      writes: () =>
        calls.filter(
          (call) =>
            ["POST", "PUT"].includes(call.init.method ?? "") &&
            call.path.includes("performance/sources"),
        ),
    };
  }
  const click = async (name: string) => {
    await act(async () =>
      fireEvent.click(screen.getByRole("button", { name })),
    );
  };
  it.each(["owner", "member"])(
    "restarts source read after StrictMode cleanup for %s",
    async (role) => {
      await mount({ strict: true, role });
      await screen.findByText(/youtube.*active.*revision 1/);
      expect(
        screen.getByRole("button", { name: "Refresh sources" }),
      ).toHaveProperty("disabled", false);
    },
  );
  it("leaves denied source reads available for explicit retry after checking membership", async () => {
    let attempts = 0;
    const h = await mount({
      read: () =>
        ++attempts === 1
          ? failure(403, "FORBIDDEN", "Analytics access is unavailable")
          : ok(page([source])),
    });
    expect(
      h.calls.filter((c) => c.path === "/api/identity/bootstrap"),
    ).toHaveLength(2);
    expect(attempts).toBe(1);
    await click("Refresh sources");
    await screen.findByText(/youtube.*active.*revision 1/);
    expect(attempts).toBe(2);
    await screen.findByRole("option", { name: /My channel/ });
    expect(
      h.calls.filter((c) => c.path.includes("source-options")),
    ).toHaveLength(2);
    expect(h.writes()).toHaveLength(0);
  });
  it.each([403, 404, 503])(
    "retries a failed account list (%i) without requiring a provider change",
    async (status) => {
      let attempts = 0;
      const h = await mount({
        options: () =>
          ++attempts === 1
            ? failure(status, "FORBIDDEN", "private account detail")
            : ok(page([option])),
      });
      await screen.findByText(/youtube.*active.*revision 1/);
      expect(attempts).toBe(1);
      await click("Refresh sources");
      expect(attempts).toBe(2);
      await screen.findByRole("option", { name: /My channel/ });
      expect(screen.queryByText(/private account detail/)).toBeNull();
      expect(screen.queryByText(/Account choices are unavailable/)).toBeNull();
      expect(h.writes()).toHaveLength(0);
    },
  );
  it("clears denied account pages, then retries from the first page after explicit refresh", async () => {
    const h = await mount({
      options: (path) =>
        path.includes("cursor=")
          ? failure(403, "FORBIDDEN", "private account detail")
          : ok(page([option], option.accountId)),
    });
    await screen.findByRole("option", { name: /My channel/ });
    fireEvent.change(screen.getByLabelText("Connected account"), {
      target: { value: option.accountId },
    });
    await click("More accounts");
    const options = () =>
      h.calls.filter((c) => c.path.includes("source-options"));
    expect(options()).toHaveLength(2);
    expect(screen.queryByText(/private account detail/)).toBeNull();
    expect(screen.queryByRole("option", { name: /My channel/ })).toBeNull();
    expect(
      screen.getByRole("button", { name: "Configure Analytics" }),
    ).toHaveProperty("disabled", true);
    expect(screen.getByText(/Account choices are unavailable/)).toBeTruthy();
    await click("Refresh sources");
    await screen.findByRole("option", { name: /My channel/ });
    expect(options()).toHaveLength(3);
    expect(options()[2].path).toBe(options()[0].path);
    expect(screen.getByLabelText("Connected account")).toHaveProperty(
      "value",
      "",
    );
    expect(h.writes()).toHaveLength(0);
  });
  it("keeps the first page on a transient failure and clears the warning after a successful retry", async () => {
    let attempts = 0;
    const h = await mount({
      options: (path) => {
        if (!path.includes("cursor="))
          return ok(page([option], option.accountId));
        if (++attempts === 1)
          return failure(503, "PROVIDER_UNAVAILABLE", "private diagnostic");
        return ok(
          page([{ ...option, accountId: metaId, label: "Other channel" }]),
        );
      },
    });
    await screen.findByRole("option", { name: /My channel/ });
    fireEvent.change(screen.getByLabelText("Connected account"), {
      target: { value: option.accountId },
    });
    await click("More accounts");
    expect(screen.getByText(/Could not load more accounts/)).toBeTruthy();
    expect(screen.getByLabelText("Connected account")).toHaveProperty(
      "value",
      option.accountId,
    );
    await click("More accounts");
    await screen.findByRole("option", { name: /Other channel/ });
    expect(screen.queryByText(/Could not load more accounts/)).toBeNull();
    expect(screen.getByLabelText("Connected account")).toHaveProperty(
      "value",
      option.accountId,
    );
    expect(h.writes()).toHaveLength(0);
  });
  it("recovers when account options fail during a source retry and the owner changes provider", async () => {
    let reads = 0;
    const h = await mount({
      read: () =>
        ++reads === 1
          ? failure(403, "FORBIDDEN", "source denied")
          : ok(page([source])),
      options: (path) =>
        path.includes("provider=meta")
          ? ok(page([{ ...option, provider: "meta", label: "Meta choice" }]))
          : failure(403, "FORBIDDEN", "private account detail"),
    });
    await click("Refresh sources");
    await screen.findByText(/youtube.*active.*revision 1/);
    expect(screen.queryByText(/private account detail/)).toBeNull();
    expect(screen.getByText(/Account choices are unavailable/)).toBeTruthy();
    fireEvent.change(screen.getByLabelText("Provider"), {
      target: { value: "meta" },
    });
    await screen.findByRole("option", { name: /Meta choice/ });
    expect(screen.queryByText(/Account choices are unavailable/)).toBeNull();
    expect(h.writes()).toHaveLength(0);
  });
  it("preserves safe same-owner Analytics refusal through actual refresh and generation remount", async () => {
    const h = await mount({
      write: () => failure(403, "FORBIDDEN", "Analytics access is unavailable"),
    });
    await screen.findByRole("button", { name: "Verify configuration" });
    await click("Verify configuration");
    expect(h.writes()).toHaveLength(1);
    expect(
      screen.getByText(
        /Analytics access was unavailable for the last source command/,
      ),
    ).toBeTruthy();
    expect(
      screen.getByRole("button", { name: "Disable source" }),
    ).toHaveProperty("disabled", false);
  });
  it("does not preserve an old denial through genuine demotion and return", async () => {
    let h: Awaited<ReturnType<typeof mount>>;
    h = await mount({
      write: () => {
        h.change("member");
        return failure(403, "FORBIDDEN", "Analytics access is unavailable");
      },
    });
    await screen.findByRole("button", { name: "Verify configuration" });
    await click("Verify configuration");
    expect(screen.queryByRole("button", { name: "Disable source" })).toBeNull();
    h.change("owner");
    await click("Recheck membership");
    expect(
      screen.queryByText(
        /Analytics access was unavailable for the last source command/,
      ),
    ).toBeNull();
    expect(h.writes()).toHaveLength(1);
  });
  it("clears refusal on a foreign workspace switch and does not replay", async () => {
    const other = "30000000-0000-4000-8000-000000000003";
    let h: Awaited<ReturnType<typeof mount>>;
    h = await mount({
      write: () => {
        h.change("owner", other);
        return failure(403, "FORBIDDEN", "Analytics access is unavailable");
      },
    });
    await screen.findByRole("button", { name: "Verify configuration" });
    await click("Verify configuration");
    expect(screen.getByLabelText("Current workspace").textContent).toBe(other);
    expect(
      screen.queryByText(
        /Analytics access was unavailable for the last source command/,
      ),
    ).toBeNull();
    expect(h.writes()).toHaveLength(1);
  });
  it("keeps legacy withdrawal available and offers no impossible verify", async () => {
    const h = await mount({
      read: () =>
        ok(
          page([
            {
              ...source,
              configuration_revision: "0",
              configured: false,
              upstream_account_id: null,
              state: "unavailable",
            },
          ]),
        ),
    });
    await screen.findByRole("button", { name: "Disable source" });
    const verify = screen.queryByRole("button", {
      name: "Verify configuration",
    });
    expect(!verify || verify.hasAttribute("disabled")).toBe(true);
    expect(h.writes()).toHaveLength(0);
  });
  it.each(["known", "other message", "other code", "other status"])(
    "classifies %s setup response without losing ambiguous retry",
    async (mode) => {
      const h = await mount({
        options: (path) =>
          ok(
            page(
              path.includes("provider=meta")
                ? [
                    {
                      ...option,
                      accountId: metaId,
                      provider: "meta",
                      state: "unavailable",
                      label: "Meta account",
                    },
                  ]
                : [option],
            ),
          ),
        write: () =>
          mode === "known"
            ? unavailable()
            : failure(
                mode === "other status" ? 502 : 503,
                mode === "other code"
                  ? "INTERNAL_ERROR"
                  : "PROVIDER_UNAVAILABLE",
                mode === "other message"
                  ? "Temporary service interruption"
                  : setupMessage,
              ),
      });
      fireEvent.change(screen.getByLabelText("Provider"), {
        target: { value: "meta" },
      });
      await screen.findByRole("option", { name: "Meta account · unavailable" });
      fireEvent.change(screen.getByLabelText("Connected account"), {
        target: { value: metaId },
      });
      await click("Configure Analytics");
      await click("Refresh sources");
      if (mode === "known") {
        expect(
          screen.queryByRole("button", {
            name: "Retry original source command",
          }),
        ).toBeNull();
        expect(
          screen.getByRole("button", { name: "Refresh Meta account metadata" }),
        ).toHaveProperty("disabled", false);
        await click("Refresh Meta account metadata");
        expect(
          h.calls.filter((call) => call.path.includes("/metrics-metadata"))[0]
            .path,
        ).toBe(`/api/advertising/${wid}/accounts/${metaId}/metrics-metadata`);
      } else {
        expect(
          screen.getByRole("button", { name: "Retry original source command" }),
        ).toBeTruthy();
        expect(
          screen.getByRole("button", { name: "Refresh Meta account metadata" }),
        ).toHaveProperty("disabled", true);
      }
      expect(h.writes()).toHaveLength(1);
    },
  );
  it("retains the command conflict reason after late options fail", async () => {
    const held = pending<Response>(),
      message = "Upstream identity changed. Create a new source.";
    await mount({
      options: () => held.promise,
      write: () => failure(409, "CONFLICT", message),
    });
    await screen.findByRole("button", { name: "Verify configuration" });
    await click("Verify configuration");
    await act(async () => held.resolve(unavailable()));
    expect(screen.getByText(message)).toBeTruthy();
  });
  it("labels the exact saved target rather than an unrelated selected account", async () => {
    const unrelated = "20000000-0000-4000-8000-000000000003";
    await mount({
      read: () =>
        ok(
          page([
            source,
            {
              ...source,
              source_id: "10000000-0000-4000-8000-000000000002",
              upstream_account_id: metaId,
              provider: "meta",
            },
          ]),
        ),
      options: () =>
        ok(
          page([
            option,
            { ...option, accountId: unrelated, label: "Other channel" },
          ]),
        ),
      write: () => Promise.reject(Error("Lost")),
    });
    await screen.findByRole("option", { name: "Other channel · connected" });
    fireEvent.change(screen.getByLabelText("Connected account"), {
      target: { value: unrelated },
    });
    await act(async () =>
      fireEvent.click(
        screen.getAllByRole("button", { name: "Disable source" })[0],
      ),
    );
    const recovery = screen.getByRole("region", {
      name: "Source command recovery",
    });
    expect(recovery.textContent).toContain("youtube");
    expect(recovery.textContent).toContain(source.source_id);
    expect(recovery.textContent).toContain(source.upstream_account_id);
    expect(recovery.textContent).not.toContain(unrelated);
  });
  it("distinguishes multiple matching current sources from absence", async () => {
    await mount({
      read: () =>
        ok(
          page([
            source,
            { ...source, source_id: "10000000-0000-4000-8000-000000000002" },
          ]),
        ),
      write: () =>
        failure(
          409,
          "CONFLICT",
          "This source already exists. Verify its configuration to use the current account connection.",
        ),
    });
    await screen.findByRole("option", { name: "My channel · connected" });
    fireEvent.change(screen.getByLabelText("Connected account"), {
      target: { value: option.accountId },
    });
    await click("Configure Analytics");
    await click("Refresh sources");
    expect(screen.queryByText(/Source was not found/)).toBeNull();
    expect(
      screen.getByText(/Multiple current sources match this account/),
    ).toBeTruthy();
    const rows = screen.getAllByRole("listitem");
    expect(rows[0].textContent).toContain(source.source_id);
    expect(rows[1].textContent).toContain(
      "10000000-0000-4000-8000-000000000002",
    );
  });
  it.each([
    "available",
    "unavailable",
    "foreign",
    "no status",
    "bad date",
    "bad revision",
  ])(
    "checks Meta refresh against the selected account and availability (%s)",
    async (result) => {
      const h = await mount({
        options: () =>
          ok(
            page([
              {
                ...option,
                provider: "meta",
                accountId: metaId,
                label: "Business",
              },
            ]),
          ),
        write: () => unavailable(),
        metadata: () =>
          ok({
            accountId: result === "foreign" ? option.accountId : metaId,
            availability:
              result === "no status"
                ? undefined
                : result === "unavailable"
                  ? "unavailable"
                  : "available",
            accountRevision: result === "bad revision" ? 0 : 5,
            verifiedAt:
              result === "bad date" ? "today" : "2026-12-16T19:00:00.000Z",
          }),
      });
      fireEvent.change(screen.getByLabelText("Provider"), {
        target: { value: "meta" },
      });
      await screen.findByRole("option", { name: "Business · connected" });
      fireEvent.change(screen.getByLabelText("Connected account"), {
        target: { value: metaId },
      });
      await click("Configure Analytics");
      await click("Refresh Meta account metadata");
      expect(Boolean(screen.queryByText(/Account metadata verified/))).toBe(
        result === "available",
      );
      if (result === "unavailable")
        expect(screen.getByText(/Meta account is unavailable/)).toBeTruthy();
      else if (result !== "available")
        expect(
          screen.getByText(/could not verify the selected Meta account/),
        ).toBeTruthy();
      expect(h.writes()).toHaveLength(1);
    },
  );
  it.each(["Provider", "Connected account"])(
    "clears Meta feedback on a different %s",
    async (field) => {
      await mount({
        options: () =>
          ok(
            page([
              {
                ...option,
                provider: "meta",
                accountId: metaId,
                label: "North",
              },
              { ...option, provider: "meta", label: "South" },
            ]),
          ),
      });
      fireEvent.change(screen.getByLabelText("Provider"), {
        target: { value: "meta" },
      });
      await screen.findByRole("option", { name: "North · connected" });
      fireEvent.change(screen.getByLabelText("Connected account"), {
        target: { value: metaId },
      });
      await click("Refresh Meta account metadata");
      expect(screen.getByText(/Account metadata verified/)).toBeTruthy();
      await act(async () =>
        fireEvent.change(screen.getByLabelText(field), {
          target: {
            value: field === "Provider" ? "youtube" : option.accountId,
          },
        }),
      );
      expect(screen.queryByText(/Account metadata verified/)).toBeNull();
    },
  );
  it.each(["lost", "refused"])(
    "waits for complete account matches without a receipt (%s)",
    async (outcome) => {
      let reads = 0;
      const h = await mount({
        read: () => {
          if (++reads === 1) return ok(page());
          if (reads === 2) return ok(page([source], source.source_id));
          return ok(
            page([
              {
                ...source,
                source_id: "10000000-0000-4000-8000-000000000002",
                state: "disabled",
              },
            ]),
          );
        },
        write: () =>
          outcome === "lost"
            ? Promise.reject(Error("Lost reply"))
            : failure(409, "CONFLICT", "Use an existing source."),
      });
      await screen.findByRole("option", { name: "My channel · connected" });
      fireEvent.change(screen.getByLabelText("Connected account"), {
        target: { value: option.accountId },
      });
      await click("Configure Analytics");
      await click("Refresh sources");
      expect(screen.queryByText(/Current source is active/)).toBeNull();
      expect(
        screen.getByText(/Load more sources to check for other matches/),
      ).toBeTruthy();
      if (outcome === "refused")
        expect(
          screen.getByRole("button", { name: "Complete source review" }),
        ).toHaveProperty("disabled", true);
      await click("More sources");
      expect(screen.getByText(/Multiple current sources match/)).toBeTruthy();
      expect(h.writes()).toHaveLength(1);
    },
  );
  it("clears a rechecked denial on a new successful privacy command", async () => {
    let count = 0,
      disabled = false;
    const h = await mount({
      read: () =>
        ok(
          page([
            {
              ...source,
              ...(disabled
                ? { state: "disabled", configuration_revision: 2 }
                : {}),
            },
          ]),
        ),
      write: () => {
        if (++count === 1)
          return failure(403, "FORBIDDEN", "Analytics access is unavailable");
        disabled = true;
        return ok({
          sourceId: source.source_id,
          configurationRevision: 2,
          state: "disabled",
        });
      },
    });
    await screen.findByRole("button", { name: "Verify configuration" });
    await click("Verify configuration");
    expect(
      screen.getByText(
        /Analytics access was unavailable for the last source command/,
      ),
    ).toBeTruthy();
    await click("Disable source");
    expect(
      screen.queryByText(
        /Analytics access was unavailable for the last source command/,
      ),
    ).toBeNull();
    expect(h.writes()).toHaveLength(2);
  });
  it("does not retain a nonmatching same-status refusal as the safe Analytics notice", async () => {
    const h = await mount({
      write: () => failure(403, "FORBIDDEN", "Different authorization failure"),
    });
    await screen.findByRole("button", { name: "Verify configuration" });
    await click("Verify configuration");
    expect(
      screen.queryByText(
        /Analytics access was unavailable for the last source command/,
      ),
    ).toBeNull();
    expect(h.writes()).toHaveLength(1);
  });
  it.each(["session", "signout"])(
    "invalidates safe refusal on %s change",
    async (change) => {
      const h = await mount({
        write: () =>
          failure(403, "FORBIDDEN", "Analytics access is unavailable"),
      });
      await screen.findByRole("button", { name: "Verify configuration" });
      await click("Verify configuration");
      expect(
        screen.getByText(
          /Analytics access was unavailable for the last source command/,
        ),
      ).toBeTruthy();
      if (change === "session") fixture.sessionId = "replacement-session";
      else fixture.signedIn = false;
      h.view.rerender(
        <WorkspaceProvider>
          <Mounted />
        </WorkspaceProvider>,
      );
      await act(async () => {});
      expect(
        screen.queryByText(
          /Analytics access was unavailable for the last source command/,
        ),
      ).toBeNull();
      expect(h.writes()).toHaveLength(1);
    },
  );
  it("keeps a disabled command uncertain despite a setup-shaped 503", async () => {
    const h = await mount({ write: () => unavailable() });
    await screen.findByRole("button", { name: "Disable source" });
    await click("Disable source");
    expect(
      screen.getByRole("button", { name: "Retry original source command" }),
    ).toBeTruthy();
    expect(h.writes()).toHaveLength(1);
  });
  it("allows current configured-source withdrawal after a known refused enable and deliberate review", async () => {
    const h = await mount({ write: () => unavailable() });
    await screen.findByRole("button", { name: "Verify configuration" });
    await click("Verify configuration");
    expect(
      screen.queryByRole("button", { name: "Retry original source command" }),
    ).toBeNull();
    await click("Refresh sources");
    await click("Complete source review");
    expect(
      screen.getByRole("button", { name: "Disable source" }),
    ).toHaveProperty("disabled", false);
    expect(h.writes()).toHaveLength(1);
  });
});
