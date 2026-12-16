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
import { MetricsSources } from "./MetricsSources";

const fixture = vi.hoisted(() => ({
  sessionId: "session-a",
  realApi: false,
  workspace: {
    actor: { id: "actor-a" },
    status: "ready",
    selectedWorkspace: { id: "a", role: "owner" },
    generation: 1,
  },
  request: vi.fn(),
}));
vi.mock("@/components/providers/workspace-provider", () => ({
  useWorkspace: () =>
    Object.assign(fixture.workspace, { current: () => fixture.workspace }),
}));
vi.mock("@clerk/nextjs", () => ({
  useAuth: () => ({
    isLoaded: true,
    isSignedIn: true,
    sessionId: fixture.sessionId,
  }),
}));
vi.mock("./api", async (original) => {
  const actual = await original<typeof import("./api")>();
  return {
    ...actual,
    usePerformanceRequest: () => {
      const real = actual.usePerformanceRequest();
      return fixture.realApi ? real : fixture.request;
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
beforeEach(() => {
  fixture.sessionId = "session-a";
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
    let deleted = false,
      attempts = 0;
    const calls: { path: string; init: RequestInit }[] = [];
    vi.stubGlobal("fetch", async (path: string, init: RequestInit) => {
      calls.push({ path, init });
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
    render(<MetricsSources />);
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
