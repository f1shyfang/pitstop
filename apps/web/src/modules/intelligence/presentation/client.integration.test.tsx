// @vitest-environment jsdom
import {
  act,
  cleanup,
  fireEvent,
  render,
  screen,
  waitFor,
  within,
} from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { Extras } from "@/components/fastlane/extras";
import {
  useWorkspace,
  WorkspaceProvider,
} from "@/components/providers/workspace-provider";
import { AudienceClient, CompetitorClient, RadarClient } from "./client";

vi.mock("./manual-evidence", () => ({ ManualEvidenceClient: () => null }));
vi.mock("./manual-insights", () => ({ ManualInsightsClient: () => null }));
vi.mock("./public-source-research", () => ({
  PublicSourceResearchClient: () => null,
}));

vi.mock("@clerk/nextjs", () => ({
  useAuth: () => ({
    isLoaded: true,
    isSignedIn: true,
    userId: "clerk-user",
    sessionId: "session-test",
  }),
  useClerk: () => ({ signOut: async () => {} }),
}));

const workspaceRows = [
  { id: "workspace-a", name: "A", role: "owner", joinedAt: "2026-01-01" },
  { id: "workspace-b", name: "B", role: "owner", joinedAt: "2026-01-01" },
];
const actor = {
  id: "actor-1",
  displayName: "Owner",
  imageUrl: null,
  email: "owner@example.test",
  timezone: "UTC",
  region: null,
};
let competitors = new Map<string, Array<Record<string, unknown>>>();
let audiences = new Map<string, Array<Record<string, unknown>>>();
let calls: Array<{
  path: string;
  method: string;
  body: string;
  key: string | null;
}> = [];
let failNextCompetitorCreate = false;
let failNextCompetitorEdit = false;
let failNextCompetitorArchive = false;
let commitFailedCompetitorArchive = false;
let holdNextCompetitorRead: "success" | "error" | null = null;
let releaseHeldCompetitorRead: (() => void) | null = null;
let holdWorkspaceA = false;
let releaseWorkspaceA: (() => void) | null = null;
const radarCompetitorId = "aaaaaaaa-bbbb-4ccc-8ddd-eeeeeeeeeee1";
const radarJobId = "bbbbbbbb-cccc-4ddd-8eee-fffffffffff1";
let radarHadResult = false;
let radarReads = 0;
let radarProgress = "idle";
let radarExcerpt: string | null = null;
let failRadarAccess = false;
let holdNextRadarRead = false;
let releaseHeldRadar: (() => void) | null = null;
let bootstrapDelay = 0;
let audienceReadDelay = 0;

function response(data: unknown, status = 200) {
  return new Response(JSON.stringify({ data, meta: { requestId: "test" } }), {
    status,
    headers: { "Content-Type": "application/json" },
  });
}

beforeEach(() => {
  for (const workspace of workspaceRows) workspace.role = "owner";
  competitors = new Map([
    ["workspace-a", []],
    ["workspace-b", []],
  ]);
  audiences = new Map([
    ["workspace-a", []],
    ["workspace-b", []],
  ]);
  calls = [];
  failNextCompetitorCreate = false;
  failNextCompetitorEdit = false;
  failNextCompetitorArchive = false;
  commitFailedCompetitorArchive = false;
  holdNextCompetitorRead = null;
  releaseHeldCompetitorRead = null;
  holdWorkspaceA = false;
  releaseWorkspaceA = null;
  radarHadResult = false;
  radarReads = 0;
  radarProgress = "idle";
  radarExcerpt = null;
  failRadarAccess = false;
  holdNextRadarRead = false;
  releaseHeldRadar = null;
  bootstrapDelay = 0;
  audienceReadDelay = 0;
  vi.stubGlobal(
    "fetch",
    vi.fn(async (input: RequestInfo | URL, init?: RequestInit) => {
      const path = String(input);
      const method = init?.method ?? "GET";
      const body = typeof init?.body === "string" ? init.body : "";
      const headers = new Headers(init?.headers);
      calls.push({ path, method, body, key: headers.get("Idempotency-Key") });
      if (path === "/api/identity/bootstrap") {
        if (bootstrapDelay)
          await new Promise((resolve) => setTimeout(resolve, bootstrapDelay));
        return response({
          actor,
          workspaces: workspaceRows,
          selectedWorkspaceId: "workspace-a",
          preferenceVersion: 1,
          nextWorkspaceCursor: null,
        });
      }
      if (path === "/api/identity/me/preferences")
        return response({ preferences: { version: 2 } });
      if (
        failRadarAccess &&
        (path.endsWith("/radar") || path.endsWith("/capabilities"))
      )
        return new Response(
          JSON.stringify({
            error: {
              code: "FORBIDDEN",
              message: "Workspace access was revoked.",
              requestId: "test",
            },
          }),
          { status: 403, headers: { "Content-Type": "application/json" } },
        );
      const workspaceId = path.includes("workspace-b")
        ? "workspace-b"
        : "workspace-a";
      if (path.endsWith("/competitors") && method === "GET") {
        if (holdNextCompetitorRead) {
          const outcome = holdNextCompetitorRead;
          holdNextCompetitorRead = null;
          const staleRows = [...(competitors.get(workspaceId) ?? [])];
          return await new Promise<Response>((resolve, reject) => {
            releaseHeldCompetitorRead = () => {
              if (outcome === "error")
                reject(new Error("Stale competitor read failed"));
              else resolve(response(staleRows));
            };
          });
        }
        if (workspaceId === "workspace-a" && holdWorkspaceA) {
          return await new Promise<Response>((resolve) => {
            releaseWorkspaceA = () =>
              resolve(
                response([
                  {
                    id: "old-a",
                    name: "Old workspace row",
                    website: null,
                    description: "",
                    metaPageId: null,
                    version: 1,
                  },
                ]),
              );
          });
        }
        return response(competitors.get(workspaceId));
      }
      if (path.endsWith("/competitors") && method === "POST") {
        if (failNextCompetitorCreate) {
          failNextCompetitorCreate = false;
          return new Response(
            JSON.stringify({
              error: {
                code: "INTERNAL_ERROR",
                message: "Temporary save error",
                requestId: "test",
              },
            }),
            { status: 500, headers: { "Content-Type": "application/json" } },
          );
        }
        const item = {
          id: "competitor-1",
          description: "",
          ...JSON.parse(body),
          version: 1,
        };
        competitors.get(workspaceId)?.push(item);
        return response(item, 201);
      }
      if (path.includes("/competitors/") && method === "PATCH") {
        if (failNextCompetitorEdit) {
          failNextCompetitorEdit = false;
          return new Response(
            JSON.stringify({
              error: {
                code: "INTERNAL_ERROR",
                message: "Temporary edit error",
                requestId: "test",
              },
            }),
            { status: 500, headers: { "Content-Type": "application/json" } },
          );
        }
        const id = path.split("/").at(-1);
        const rows = competitors.get(workspaceId) ?? [];
        const index = rows.findIndex((item) => item.id === id);
        rows[index] = { ...rows[index], ...JSON.parse(body), version: 2 };
        return response(rows[index]);
      }
      if (path.includes("/competitors/") && method === "DELETE") {
        if (failNextCompetitorArchive) {
          failNextCompetitorArchive = false;
          if (commitFailedCompetitorArchive) {
            const id = path.split("/").at(-1);
            competitors.set(
              workspaceId,
              (competitors.get(workspaceId) ?? []).filter(
                (item) => item.id !== id,
              ),
            );
          }
          return new Response(
            JSON.stringify({
              error: {
                code: "INTERNAL_ERROR",
                message: "Temporary archive error",
                requestId: "test",
              },
            }),
            { status: 500, headers: { "Content-Type": "application/json" } },
          );
        }
        const id = path.split("/").at(-1);
        competitors.set(
          workspaceId,
          (competitors.get(workspaceId) ?? []).filter((item) => item.id !== id),
        );
        return response({ id, archived: true });
      }
      if (path.endsWith("/audiences") && method === "GET") {
        if (audienceReadDelay)
          await new Promise((resolve) =>
            setTimeout(resolve, audienceReadDelay),
          );
        return response({ setVersion: 1, items: audiences.get(workspaceId) });
      }
      if (path.endsWith("/audiences") && method === "PUT") {
        const input = JSON.parse(body) as {
          items: Array<Record<string, unknown>>;
        };
        const saved = input.items.map((item, index) => ({
          id: `audience-${index + 1}`,
          description: "",
          version: 1,
          position: index,
          ...item,
        }));
        audiences.set(workspaceId, saved);
        return response({ setVersion: 2, items: saved });
      }
      if (path.endsWith("/research-jobs") && method === "POST") {
        radarProgress = "queued";
        return response(
          {
            id: radarJobId,
            type: "competitor_ads",
            state: "queued",
            deduplicated: false,
          },
          202,
        );
      }
      if (path.endsWith("/radar")) {
        radarReads++;
        const running =
          (radarProgress === "running" && radarReads === 1) ||
          radarProgress === "queued";
        if (radarExcerpt) radarHadResult = true;
        const hasResult =
          radarHadResult || (radarProgress === "running" && radarReads > 1);
        const count = competitors.get(workspaceId)?.length ?? 0;
        const radarSnapshot = {
          generation: radarReads,
          status: running
            ? "queued"
            : radarExcerpt
              ? "observations"
              : radarHadResult
                ? "results_unavailable"
                : hasResult
                  ? "zero_results"
                  : count
                    ? "never_researched"
                    : "no_competitors",
          activeCompetitorCount: count,
          newestRefresh: running
            ? {
                id: radarJobId,
                state: "running",
                reason: null,
                finishedAt: null,
                cancelRequested: false,
                unresolved: true,
                unknownCount: 0,
              }
            : hasResult
              ? {
                  id: radarJobId,
                  state: "succeeded",
                  reason: null,
                  finishedAt: "2026-12-16T10:00:00.000Z",
                  cancelRequested: false,
                  unresolved: false,
                  unknownCount: 0,
                }
              : null,
          lastSuccessfulAt: hasResult ? "2026-12-16T10:00:00.000Z" : null,
          resultJobId: hasResult ? radarJobId : null,
          resultState: hasResult ? "succeeded" : null,
          deliveredCount: radarHadResult ? 1 : 0,
          unavailableCount: radarHadResult && !radarExcerpt ? 1 : 0,
          page: 1,
          pageCount: 1,
          openRefreshes: running
            ? [
                {
                  id: radarJobId,
                  state: "running",
                  cancelRequested: false,
                  unknownCount: 0,
                  plannedCount: 1,
                  completedCount: 0,
                },
              ]
            : [],
          observations: radarExcerpt
            ? [
                {
                  id: "cccccccc-dddd-4eee-8fff-aaaaaaaaaaa1",
                  competitor_id: radarCompetitorId,
                  target_version: 1,
                  current_target_version: 1,
                  captured_revision: 1,
                  excerpt: radarExcerpt,
                  reference_url: "https://example.test/source",
                  captured_at: "2026-12-16T10:00:00.000Z",
                  observed_at: null,
                  stale: false,
                },
              ]
            : [],
        };
        if (holdNextRadarRead) {
          holdNextRadarRead = false;
          return await new Promise<Response>((resolve) => {
            releaseHeldRadar = () => resolve(response(radarSnapshot));
          });
        }
        return response(radarSnapshot);
      }
      if (path.endsWith("/capabilities"))
        return response({
          research: {
            competitorAds: { available: true, unavailableReasons: [] },
            meta: true,
            billing: false,
            durableWorker: true,
            privacy: false,
            unavailableReasons: [],
          },
        });
      return response({});
    }),
  );
});
afterEach(() => cleanup());

const workspaceCapture: { snapshot?: ReturnType<typeof useWorkspace> } = {};
const capturedWorkspace = () => workspaceCapture.snapshot;
function CaptureWorkspace() {
  workspaceCapture.snapshot = useWorkspace();
  return null;
}

function SwitchWorkspace() {
  const workspace = useWorkspace();
  return (
    <button
      type="button"
      onClick={() => void workspace.selectWorkspace("workspace-b")}
    >
      <span data-testid="workspace-status">{workspace.status}</span>
      Switch workspace
    </button>
  );
}

function renderClient(client: React.ReactNode) {
  return render(
    <WorkspaceProvider>
      <SwitchWorkspace />
      {client}
    </WorkspaceProvider>,
  );
}

describe("workspace-backed Intelligence clients", () => {
  it("waits for workspace bootstrap before reporting an empty competitor list or a sign-in error", async () => {
    let release!: () => void;
    const held = new Promise<void>((resolve) => {
      release = resolve;
    });
    const original = vi.mocked(fetch).getMockImplementation();
    if (!original) throw Error("Expected controlled workspace requests");
    vi.mocked(fetch).mockImplementationOnce(async (...args) => {
      await held;
      return original(...args);
    });
    renderClient(<CompetitorClient notify={vi.fn()} />);
    try {
      await act(async () => {});
      expect(screen.getByTestId("workspace-status").textContent).toBe(
        "loading",
      );
      expect(screen.queryByRole("alert")).toBeNull();
      expect(screen.queryByText("No competitors yet")).toBeNull();
      expect(screen.queryByRole("dialog")).toBeNull();
      expect(screen.getByText("Loading competitors…")).toBeTruthy();
      expect(calls).toHaveLength(0);
    } finally {
      await act(async () => release());
    }
    await screen.findByText("No competitors yet");
    expect(calls.filter((c) => c.path.endsWith("/competitors"))).toHaveLength(
      1,
    );
  });

  it("recovers a failed initial read without claiming a workspace has no competitors", async () => {
    competitors.set("workspace-a", [
      {
        id: "competitor-1",
        name: "Still here",
        version: 1,
        website: null,
        description: "",
        metaPageId: null,
      },
    ]);
    holdNextCompetitorRead = "error";
    renderClient(<CompetitorClient notify={vi.fn()} />);
    await waitFor(() => expect(releaseHeldCompetitorRead).toBeTruthy());
    await act(async () => releaseHeldCompetitorRead?.());
    expect(await screen.findByRole("alert")).toBeTruthy();
    expect(screen.queryByText("No competitors yet")).toBeNull();
    expect(
      (screen.getByRole("button", { name: /^Add$/ }) as HTMLButtonElement)
        .disabled,
    ).toBe(true);
    fireEvent.click(
      screen.getByRole("button", { name: "Retry loading competitors" }),
    );
    await screen.findByRole("button", { name: /Still here/ });
    expect(screen.queryByRole("alert")).toBeNull();
    expect(calls.filter((c) => c.method !== "GET").map((c) => c.path)).toEqual([
      "/api/identity/bootstrap",
    ]);
    expect(
      calls.filter((c) => c.path.endsWith("/competitors")).map((c) => c.method),
    ).toEqual(["GET", "GET"]);
  });

  it.each([false, true])(
    "keeps the competitor editor on a preference change (retry %s)",
    async (retry) => {
      renderClient(
        <>
          <CaptureWorkspace />
          <CompetitorClient notify={vi.fn()} />
        </>,
      );
      await screen.findByText("No competitors yet");
      fireEvent.click(screen.getByRole("button", { name: /^Add$/ }));
      fireEvent.change(screen.getByLabelText("Name"), {
        target: { value: "Current competitor" },
      });
      if (retry) {
        failNextCompetitorCreate = true;
        fireEvent.click(screen.getByRole("button", { name: "Add competitor" }));
        await screen.findAllByText("Temporary save error");
      }
      await act(async () => capturedWorkspace()?.updatePreferenceVersion(4));
      expect(capturedWorkspace()?.preferenceVersion).toBe(4);
      expect(screen.getByDisplayValue("Current competitor")).toBeTruthy();
      fireEvent.click(
        screen.getByRole("button", {
          name: retry ? "Retry save" : "Add competitor",
        }),
      );
      await screen.findByRole("button", { name: /Current competitor/ });
      const sent = calls.filter(
        (c) => c.method === "POST" && c.path.endsWith("/competitors"),
      );
      expect(sent).toHaveLength(retry ? 2 : 1);
      expect(sent.at(-1)).toEqual(sent[0]);
    },
  );

  it.each(["save", "archive"])(
    "keeps a retired competitor %s readback out of a second workspace",
    async (mode) => {
      const notify = vi.fn();
      if (mode === "archive")
        competitors.set("workspace-a", [
          {
            id: "competitor-1",
            name: "Historical row",
            version: 1,
            website: null,
            description: "",
            metaPageId: null,
          },
        ]);
      renderClient(<CompetitorClient notify={notify} />);
      if (mode === "save") {
        await screen.findByText("No competitors yet");
        fireEvent.click(screen.getByRole("button", { name: /^Add$/ }));
        fireEvent.change(screen.getByLabelText("Name"), {
          target: { value: "Current competitor" },
        });
      } else {
        fireEvent.click(
          await screen.findByRole("button", { name: /Historical row/ }),
        );
        fireEvent.click(screen.getByRole("button", { name: "Remove" }));
      }
      holdNextCompetitorRead = "success";
      fireEvent.click(
        screen.getByRole("button", {
          name: mode === "save" ? "Add competitor" : "Confirm remove",
        }),
      );
      try {
        await waitFor(() => expect(releaseHeldCompetitorRead).toBeTruthy());
        fireEvent.click(
          screen.getByRole("button", { name: /Switch workspace/ }),
        );
        await waitFor(() =>
          expect(
            calls.some((call) => call.path.includes("workspace-b/competitors")),
          ).toBe(true),
        );
        await screen.findByText("No competitors yet");
      } finally {
        await act(async () => releaseHeldCompetitorRead?.());
      }
      expect(notify).not.toHaveBeenCalled();
      expect(
        calls.filter((c) => c.path.includes("workspace-b/competitors")),
      ).toHaveLength(1);
      expect(screen.queryByText("Historical row")).toBeNull();
      expect(screen.queryByText("Current competitor")).toBeNull();
    },
  );

  it("keeps a confirmed removal out of Radar even if the editor is dismissed before readback", async () => {
    competitors.set("workspace-a", [
      {
        id: radarCompetitorId,
        name: "Archive me",
        version: 2,
        website: null,
        description: "",
        metaPageId: "1234",
      },
    ]);
    renderClient(<Extras path="/radar" notify={vi.fn()} />);
    await screen.findByText("1 active competitors · never researched");
    fireEvent.click(await screen.findByLabelText("Select Archive me"));
    fireEvent.click(screen.getByLabelText("Use 1 Pilot research unit"));
    fireEvent.click(screen.getByRole("button", { name: "Your competitors" }));
    const drawer = await screen.findByRole("dialog", {
      name: "Your competitors",
    });
    fireEvent.click(
      await within(drawer).findByRole("button", { name: /Archive me/ }),
    );
    fireEvent.click(screen.getByRole("button", { name: "Remove" }));
    holdNextCompetitorRead = "success";
    fireEvent.click(screen.getByRole("button", { name: "Confirm remove" }));
    try {
      await waitFor(() => expect(releaseHeldCompetitorRead).toBeTruthy());
      fireEvent.keyDown(document, { key: "Escape" });
      fireEvent.keyDown(document, { key: "Escape" });
      await screen.findByText("0 active competitors · no competitors");
      expect(screen.queryByLabelText("Select Archive me")).toBeNull();
      expect(
        (
          screen.getByRole("button", {
            name: "Refresh ads",
          }) as HTMLButtonElement
        ).disabled,
      ).toBe(true);
    } finally {
      await act(async () => releaseHeldCompetitorRead?.());
    }
    expect(calls.filter((c) => c.method === "DELETE")).toHaveLength(1);
    expect(screen.queryByLabelText("Select Archive me")).toBeNull();
  });

  it.each(["Escape", "Close", "backdrop", "drawer", "outer backdrop"])(
    "keeps the exact competitor create request through %s and a lost response",
    async (dismissal) => {
      const adapter = vi.mocked(fetch).getMockImplementation();
      if (!adapter) throw new Error("Missing test API");
      let loseReply: (() => void) | undefined;
      let commits = 0;
      vi.mocked(fetch).mockImplementation(async (path, init) => {
        if (init?.method !== "POST" || !String(path).endsWith("/competitors"))
          return adapter(path, init);
        if (loseReply) {
          calls.push({
            path: String(path),
            method: "POST",
            body: String(init.body),
            key: new Headers(init.headers).get("Idempotency-Key"),
          });
          return response(competitors.get("workspace-a")?.[0], 201);
        }
        await adapter(path, init);
        commits++;
        await new Promise<void>((resolve) => {
          loseReply = resolve;
        });
        throw new Error("Lost reply");
      });
      renderClient(<Extras path="/radar" notify={vi.fn()} />);
      await screen.findByText("0 active competitors · no competitors");
      fireEvent.click(screen.getByRole("button", { name: "Your competitors" }));
      const drawer = await screen.findByRole("dialog", {
        name: "Your competitors",
      });
      await within(drawer).findByText("No competitors yet");
      fireEvent.click(within(drawer).getByRole("button", { name: /^Add$/ }));
      const editor = await screen.findByRole("dialog", {
        name: "Add a competitor",
      });
      fireEvent.change(within(editor).getByLabelText("Name"), {
        target: { value: "Already saved" },
      });
      fireEvent.click(
        within(editor).getByRole("button", { name: "Add competitor" }),
      );
      await waitFor(() => expect(loseReply).toBeTruthy());
      if (dismissal === "Escape")
        fireEvent.keyDown(document, { key: "Escape" });
      else if (dismissal === "backdrop" || dismissal === "outer backdrop")
        fireEvent.click(
          screen.getAllByRole("button", { name: "Close dialog" })[
            dismissal === "backdrop" ? 1 : 0
          ],
        );
      else if (dismissal === "drawer")
        fireEvent.click(
          within(drawer).getAllByRole("button", { name: "Close" })[0],
        );
      else
        fireEvent.click(within(editor).getByRole("button", { name: "Close" }));
      await act(async () => loseReply?.());
      expect(screen.getByDisplayValue("Already saved")).toBeTruthy();
      fireEvent.keyDown(document, { key: "Escape" });
      fireEvent.click(screen.getByRole("button", { name: "Retry save" }));
      await within(drawer).findByRole("button", { name: /Already saved/ });
      const attempts = calls.filter(
        (c) => c.method === "POST" && c.path.endsWith("/competitors"),
      );
      expect(attempts).toHaveLength(2);
      expect(attempts[0].key).toBeTruthy();
      expect(attempts[1]).toEqual(attempts[0]);
      expect(commits).toBe(1);
    },
  );

  it.each(["save", "archive"])(
    "refreshes after an explicit stop without repeating the uncertain %s",
    async (mode) => {
      if (mode === "archive") {
        competitors.set("workspace-a", [
          {
            id: "archive-competitor",
            name: "Retired row",
            version: 3,
            website: null,
            description: "",
            metaPageId: null,
          },
        ]);
        failNextCompetitorArchive = true;
        commitFailedCompetitorArchive = true;
      } else failNextCompetitorCreate = true;
      renderClient(<CompetitorClient notify={vi.fn()} />);
      if (mode === "save") {
        await screen.findByText("No competitors yet");
        fireEvent.click(screen.getByRole("button", { name: /^Add$/ }));
        fireEvent.change(screen.getByLabelText("Name"), {
          target: { value: "Local edit" },
        });
        fireEvent.click(screen.getByRole("button", { name: "Add competitor" }));
      } else {
        fireEvent.click(
          await screen.findByRole("button", { name: /Retired row/ }),
        );
        fireEvent.click(screen.getByRole("button", { name: "Remove" }));
        fireEvent.click(screen.getByRole("button", { name: "Confirm remove" }));
        await screen.findByRole("button", { name: "Retry remove" });
        fireEvent.click(screen.getByRole("button", { name: "Cancel" }));
      }
      await screen.findByText(/Stopping retries does not undo/);
      fireEvent.click(screen.getByRole("button", { name: "Close" }));
      holdNextCompetitorRead = "success";
      fireEvent.click(screen.getByRole("button", { name: "Stop retrying" }));
      try {
        await waitFor(() => expect(releaseHeldCompetitorRead).toBeTruthy());
        expect(screen.queryByRole("dialog")).toBeNull();
        expect(
          (screen.getByRole("button", { name: /^Add$/ }) as HTMLButtonElement)
            .disabled,
        ).toBe(true);
      } finally {
        await act(async () => releaseHeldCompetitorRead?.());
      }
      await screen.findByText("No competitors yet");
      expect(
        (screen.getByRole("button", { name: /^Add$/ }) as HTMLButtonElement)
          .disabled,
      ).toBe(false);
      expect(
        calls.filter(
          (c) => c.path.includes("/competitors") && c.method !== "GET",
        ),
      ).toHaveLength(1);
    },
  );
  it("offers an explicit retry when the current competitor read aborts", async () => {
    const adapter = vi.mocked(fetch).getMockImplementation();
    if (!adapter) throw new Error("Missing test API");
    let abort = true;
    vi.mocked(fetch).mockImplementation(async (path, init) => {
      if (abort && String(path).endsWith("/competitors")) {
        abort = false;
        throw Object.assign(new Error("Load interrupted"), {
          name: "AbortError",
        });
      }
      return adapter(path, init);
    });
    renderClient(<CompetitorClient notify={vi.fn()} />);
    const retry = await screen.findByRole("button", {
      name: "Retry loading competitors",
    });
    expect(screen.queryByText("No competitors yet")).toBeNull();
    expect(
      (screen.getByRole("button", { name: /^Add$/ }) as HTMLButtonElement)
        .disabled,
    ).toBe(true);
    fireEvent.click(retry);
    await screen.findByText("No competitors yet");
  });

  it("lets a newer read supersede a held confirmation read without an old notice", async () => {
    const notify = vi.fn();
    renderClient(<CompetitorClient notify={notify} />);
    await screen.findByText("No competitors yet");
    fireEvent.click(screen.getByRole("button", { name: /^Add$/ }));
    fireEvent.change(screen.getByLabelText("Name"), {
      target: { value: "Acknowledged row" },
    });
    holdNextCompetitorRead = "success";
    fireEvent.click(screen.getByRole("button", { name: "Add competitor" }));
    try {
      await waitFor(() => expect(releaseHeldCompetitorRead).toBeTruthy());
      act(() => {
        window.dispatchEvent(new Event("intelligence:competitors-changed"));
      });
      const row = await screen.findByRole("button", {
        name: /Acknowledged row/,
      });
      expect((row as HTMLButtonElement).disabled).toBe(false);
      fireEvent.click(row);
      fireEvent.change(screen.getByLabelText("Name"), {
        target: { value: "My later edit" },
      });
    } finally {
      await act(async () => releaseHeldCompetitorRead?.());
    }
    expect(notify).not.toHaveBeenCalled();
    expect(screen.getByDisplayValue("My later edit")).toBeTruthy();
  });

  it("retains failed create input, reuses its idempotency key, edits, cancels, and removes", async () => {
    const notify = vi.fn();
    failNextCompetitorCreate = true;
    renderClient(<CompetitorClient notify={notify} />);
    await screen.findByTestId("workspace-status");
    await waitFor(() =>
      expect(screen.getByTestId("workspace-status").textContent).toBe("ready"),
    );
    await screen.findByText("No competitors yet");
    fireEvent.click(screen.getByRole("button", { name: /Add/ }));
    fireEvent.change(screen.getByLabelText("Name"), {
      target: { value: "Northwind" },
    });
    fireEvent.change(screen.getByLabelText("Website"), {
      target: { value: "northwind.example" },
    });
    fireEvent.click(screen.getByRole("button", { name: "Add competitor" }));
    await screen.findAllByText("Temporary save error");
    expect((screen.getByLabelText("Name") as HTMLInputElement).value).toBe(
      "Northwind",
    );
    fireEvent.click(screen.getByRole("button", { name: "Retry save" }));
    await screen.findByText("Northwind");
    const posts = calls.filter(
      (call) => call.method === "POST" && call.path.endsWith("/competitors"),
    );
    expect(posts).toHaveLength(2);
    expect(posts[0]?.key).toBeTruthy();
    expect(posts[1]?.key).toBe(posts[0]?.key);

    fireEvent.click(screen.getByRole("button", { name: /Northwind/ }));
    fireEvent.change(screen.getByLabelText("Name"), {
      target: { value: "Northwind Labs" },
    });
    fireEvent.click(screen.getByRole("button", { name: "Cancel" }));
    expect(calls.some((call) => call.method === "PATCH")).toBe(false);

    fireEvent.click(screen.getByRole("button", { name: /Northwind/ }));
    fireEvent.change(screen.getByLabelText("Name"), {
      target: { value: "Northwind Labs" },
    });
    fireEvent.click(screen.getByRole("button", { name: "Save" }));
    await screen.findByText("Northwind Labs");
    expect(calls.some((call) => call.method === "PATCH")).toBe(true);

    fireEvent.click(screen.getByRole("button", { name: /Northwind Labs/ }));
    fireEvent.click(screen.getByRole("button", { name: "Remove" }));
    fireEvent.click(screen.getByRole("button", { name: "Confirm remove" }));
    await screen.findByText("No competitors yet");
    expect(calls.some((call) => call.method === "DELETE")).toBe(true);
  });

  it("retains competitor descriptions through create retry, edit retry, cancel and clearing", async () => {
    failNextCompetitorCreate = true;
    renderClient(<CompetitorClient notify={vi.fn()} />);
    await waitFor(() => {
      expect(screen.getByTestId("workspace-status").textContent).toBe("ready");
      expect(
        (screen.getByRole("button", { name: /^Add$/ }) as HTMLButtonElement)
          .disabled,
      ).toBe(false);
    });
    fireEvent.click(screen.getByRole("button", { name: /^Add$/ }));
    fireEvent.change(screen.getByLabelText("Name"), {
      target: { value: "Description competitor" },
    });
    const description = screen.getByLabelText(
      "Description",
    ) as HTMLTextAreaElement;
    expect(description.maxLength).toBe(4000);
    expect(description.required).toBe(false);
    const original = "A retained description\nwith another line";
    fireEvent.change(description, { target: { value: original } });
    fireEvent.click(screen.getByRole("button", { name: "Add competitor" }));
    await screen.findAllByText("Temporary save error");
    expect(description.value).toBe(original);
    expect(description.disabled).toBe(true);
    fireEvent.click(screen.getByRole("button", { name: "Retry save" }));
    await screen.findByRole("button", { name: /Description competitor/ });
    const posts = calls.filter(
      (call) => call.method === "POST" && call.path.endsWith("/competitors"),
    );
    expect(posts).toHaveLength(2);
    expect(posts[1].body).toBe(posts[0].body);
    expect(posts[1].key).toBe(posts[0].key);
    expect(JSON.parse(posts[0].body).description).toBe(original);
    expect(competitors.get("workspace-a")?.[0].description).toBe(original);

    fireEvent.click(
      screen.getByRole("button", { name: /Description competitor/ }),
    );
    expect(
      (screen.getByLabelText("Description") as HTMLTextAreaElement).value,
    ).toBe(original);
    fireEvent.change(screen.getByLabelText("Description"), {
      target: { value: "Discard this" },
    });
    fireEvent.click(screen.getByRole("button", { name: "Cancel" }));
    expect(calls.some((call) => call.method === "PATCH")).toBe(false);
    fireEvent.click(
      screen.getByRole("button", { name: /Description competitor/ }),
    );
    expect(
      (screen.getByLabelText("Description") as HTMLTextAreaElement).value,
    ).toBe(original);
    const revised = "Revised description";
    fireEvent.change(screen.getByLabelText("Description"), {
      target: { value: revised },
    });
    failNextCompetitorEdit = true;
    fireEvent.click(screen.getByRole("button", { name: "Save" }));
    await screen.findAllByText("Temporary edit error");
    expect(
      (screen.getByLabelText("Description") as HTMLTextAreaElement).value,
    ).toBe(revised);
    expect(
      (screen.getByLabelText("Description") as HTMLTextAreaElement).disabled,
    ).toBe(true);
    fireEvent.click(screen.getByRole("button", { name: "Retry save" }));
    await screen.findByText(revised);
    const patches = calls.filter((call) => call.method === "PATCH");
    expect(patches).toHaveLength(2);
    expect(patches[1].body).toBe(patches[0].body);
    expect(patches[1].key).toBe(patches[0].key);
    expect(JSON.parse(patches[0].body)).toMatchObject({
      description: revised,
      expectedVersion: 1,
    });
    fireEvent.click(
      screen.getByRole("button", { name: /Description competitor/ }),
    );
    fireEvent.change(screen.getByLabelText("Description"), {
      target: { value: "" },
    });
    fireEvent.click(screen.getByRole("button", { name: "Save" }));
    await waitFor(() => expect(screen.queryByRole("dialog")).toBeNull());
    expect(competitors.get("workspace-a")?.[0].description).toBe("");
    expect(
      JSON.parse(
        calls.filter((call) => call.method === "PATCH").at(-1)?.body ?? "{}",
      ).description,
    ).toBe("");
    fireEvent.click(screen.getByRole("button", { name: /^Add$/ }));
    expect(
      (screen.getByLabelText("Description") as HTMLTextAreaElement).value,
    ).toBe("");
  });

  it.each([false, true])(
    "discards competitor description drafts on workspace switch (pending retry %s)",
    async (pendingRetry) => {
      renderClient(<CompetitorClient notify={vi.fn()} />);
      await waitFor(() => {
        expect(screen.getByTestId("workspace-status").textContent).toBe(
          "ready",
        );
        expect(
          (screen.getByRole("button", { name: /^Add$/ }) as HTMLButtonElement)
            .disabled,
        ).toBe(false);
      });
      fireEvent.click(screen.getByRole("button", { name: /^Add$/ }));
      fireEvent.change(screen.getByLabelText("Name"), {
        target: { value: "Workspace A draft" },
      });
      fireEvent.change(screen.getByLabelText("Description"), {
        target: { value: "Private workspace A description" },
      });
      if (pendingRetry) {
        failNextCompetitorCreate = true;
        fireEvent.click(screen.getByRole("button", { name: "Add competitor" }));
        await screen.findAllByText("Temporary save error");
      }
      fireEvent.click(screen.getByRole("button", { name: /Switch workspace/ }));
      await waitFor(() => {
        expect(screen.queryByRole("dialog")).toBeNull();
        expect(screen.getByTestId("workspace-status").textContent).toBe(
          "ready",
        );
        expect(screen.queryByText("Loading competitors…")).toBeNull();
        expect(
          (screen.getByRole("button", { name: /^Add$/ }) as HTMLButtonElement)
            .disabled,
        ).toBe(false);
        expect(
          calls.some(
            (call) =>
              call.method === "GET" &&
              call.path.includes("workspace-b/competitors"),
          ),
        ).toBe(true);
      });
      fireEvent.click(screen.getByRole("button", { name: /^Add$/ }));
      expect(
        (screen.getByLabelText("Description") as HTMLTextAreaElement).value,
      ).toBe("");
      expect(
        (screen.getByLabelText("Description") as HTMLTextAreaElement).disabled,
      ).toBe(false);
      expect(
        calls.some(
          (call) => call.method === "POST" && call.path.includes("workspace-b"),
        ),
      ).toBe(false);
    },
  );

  it("shows members persisted competitor details with read-only controls", async () => {
    workspaceRows[0].role = "member";
    competitors.set("workspace-a", [
      {
        id: "member-competitor",
        name: "Saved competitor",
        website: "https://saved.example",
        description: "Saved description",
        metaPageId: null,
        version: 1,
      },
    ]);
    renderClient(<CompetitorClient notify={vi.fn()} />);
    await screen.findByText("Saved description");
    expect(
      (screen.getByRole("button", { name: /^Add$/ }) as HTMLButtonElement)
        .disabled,
    ).toBe(true);
    const row = screen.getByRole("button", { name: /Saved competitor/ });
    expect((row as HTMLButtonElement).disabled).toBe(true);
    fireEvent.click(row);
    fireEvent.click(screen.getByRole("button", { name: /^Add$/ }));
    expect(screen.queryByRole("dialog")).toBeNull();
    expect(
      calls.some(
        (call) =>
          ["POST", "PATCH", "DELETE"].includes(call.method) &&
          call.path.includes("/competitors"),
      ),
    ).toBe(false);
  });

  it.each(["save", "remove"] as const)(
    "blocks a stale owner's %s callback after authoritative role loss",
    async (action) => {
      workspaceCapture.snapshot = undefined;
      competitors.set("workspace-a", [
        {
          id: "stale-owner-competitor",
          name: "Existing competitor",
          website: null,
          description: "Persisted description",
          metaPageId: null,
          version: 1,
        },
      ]);
      renderClient(
        <>
          <CaptureWorkspace />
          <CompetitorClient notify={vi.fn()} />
        </>,
      );
      await screen.findByText("Persisted description");
      fireEvent.click(
        screen.getByRole("button", { name: /Existing competitor/ }),
      );
      fireEvent.change(screen.getByLabelText("Description"), {
        target: { value: "Stale edit" },
      });
      const snapshot = capturedWorkspace();
      const selectedWorkspace = snapshot?.selectedWorkspace;
      if (!snapshot || !selectedWorkspace)
        throw Error("Workspace fixture unavailable");
      const authoritative = vi.spyOn(snapshot, "current").mockReturnValue({
        ...snapshot,
        selectedWorkspace: { ...selectedWorkspace, role: "member" },
      });
      try {
        if (action === "save") {
          const form = screen.getByRole("dialog").querySelector("form");
          if (!form) throw Error("Competitor form unavailable");
          fireEvent.submit(form);
        } else fireEvent.click(screen.getByRole("button", { name: "Remove" }));
        expect(
          calls.some((call) => ["PATCH", "DELETE"].includes(call.method)),
        ).toBe(false);
        expect(competitors.get("workspace-a")?.[0].description).toBe(
          "Persisted description",
        );
      } finally {
        authoritative.mockRestore();
      }
    },
  );

  it.each([false, true])(
    "confirms competitor archive, cancels without writes, and retries the exact confirmed request (lost response %s)",
    async (lostResponse) => {
      competitors.set("workspace-a", [
        {
          id: "archive-competitor",
          name: "Archive candidate",
          website: null,
          description: "Saved history",
          metaPageId: null,
          version: 7,
        },
      ]);
      renderClient(<CompetitorClient notify={vi.fn()} />);
      await screen.findByText("Saved history");
      fireEvent.click(
        screen.getByRole("button", { name: /Archive candidate/ }),
      );
      fireEvent.click(screen.getByRole("button", { name: "Remove" }));
      expect(calls.some((call) => call.method === "DELETE")).toBe(false);
      expect(screen.getByText("Remove Archive candidate?")).toBeTruthy();
      fireEvent.click(screen.getByRole("button", { name: "Cancel" }));
      expect(screen.getByRole("dialog", { name: "Competitor" })).toBeTruthy();
      expect(
        (screen.getByLabelText("Description") as HTMLTextAreaElement).value,
      ).toBe("Saved history");
      expect(calls.some((call) => call.method === "DELETE")).toBe(false);
      fireEvent.click(screen.getByRole("button", { name: "Remove" }));
      failNextCompetitorArchive = true;
      commitFailedCompetitorArchive = lostResponse;
      fireEvent.click(screen.getByRole("button", { name: "Confirm remove" }));
      await screen.findAllByText("Temporary archive error");
      if (lostResponse) {
        act(() =>
          window.dispatchEvent(new Event("intelligence:competitors-changed")),
        );
        await screen.findByText("No competitors yet");
        await waitFor(() =>
          expect(
            (
              screen.getByRole("button", {
                name: "Retry remove",
              }) as HTMLButtonElement
            ).disabled,
          ).toBe(false),
        );
      }
      fireEvent.click(screen.getByRole("button", { name: "Cancel" }));
      expect(screen.queryByText("Remove Archive candidate?")).toBeNull();
      fireEvent.click(screen.getByRole("button", { name: "Retry remove" }));
      fireEvent.click(screen.getByRole("button", { name: "Retry remove" }));
      await screen.findByText("No competitors yet");
      const deletes = calls.filter((call) => call.method === "DELETE");
      expect(deletes).toHaveLength(2);
      expect(deletes[0].key).toBeTruthy();
      expect(deletes[1]).toEqual(deletes[0]);
      expect(JSON.parse(deletes[0].body)).toEqual({ expectedVersion: 7 });
    },
  );

  it("discards an archive confirmation when switching workspaces", async () => {
    competitors.set("workspace-a", [
      {
        id: "archive-competitor",
        name: "Archive candidate",
        website: null,
        description: "Saved history",
        metaPageId: null,
        version: 7,
      },
    ]);
    renderClient(<CompetitorClient notify={vi.fn()} />);
    await screen.findByText("Saved history");
    fireEvent.click(screen.getByRole("button", { name: /Archive candidate/ }));
    fireEvent.click(screen.getByRole("button", { name: "Remove" }));
    fireEvent.click(screen.getByRole("button", { name: /Switch workspace/ }));
    await waitFor(() => {
      expect(screen.queryByRole("dialog")).toBeNull();
      expect(
        (screen.getByRole("button", { name: /^Add$/ }) as HTMLButtonElement)
          .disabled,
      ).toBe(false);
      expect(
        calls.some(
          (call) =>
            call.method === "GET" &&
            call.path.includes("workspace-b/competitors"),
        ),
      ).toBe(true);
    });
    fireEvent.click(screen.getByRole("button", { name: /^Add$/ }));
    expect(screen.queryByRole("button", { name: "Confirm remove" })).toBeNull();
    expect(calls.some((call) => call.method === "DELETE")).toBe(false);
    expect(competitors.get("workspace-a")).toHaveLength(1);
  });

  it.each(["role", "workspace", "version"] as const)(
    "denies confirmed archive after %s changes",
    async (change) => {
      workspaceCapture.snapshot = undefined;
      competitors.set("workspace-a", [
        {
          id: "archive-competitor",
          name: "Archive candidate",
          website: null,
          description: "Saved history",
          metaPageId: null,
          version: 7,
        },
      ]);
      renderClient(
        <>
          <CaptureWorkspace />
          <CompetitorClient notify={vi.fn()} />
        </>,
      );
      await screen.findByText("Saved history");
      fireEvent.click(
        screen.getByRole("button", { name: /Archive candidate/ }),
      );
      fireEvent.click(screen.getByRole("button", { name: "Remove" }));
      expect(calls.some((call) => call.method === "DELETE")).toBe(false);
      const snapshot = capturedWorkspace();
      const selectedWorkspace = snapshot?.selectedWorkspace;
      if (!snapshot || !selectedWorkspace)
        throw Error("Workspace fixture unavailable");
      if (change === "version") {
        const rows = competitors.get("workspace-a");
        if (!rows?.[0]) throw Error("Competitor fixture unavailable");
        rows[0].version = 8;
        act(() =>
          window.dispatchEvent(new Event("intelligence:competitors-changed")),
        );
        await waitFor(() =>
          expect(
            (
              screen.getByRole("button", {
                name: "Confirm remove",
              }) as HTMLButtonElement
            ).disabled,
          ).toBe(false),
        );
      }
      const authoritative =
        change === "version"
          ? null
          : vi.spyOn(snapshot, "current").mockReturnValue({
              ...snapshot,
              selectedWorkspace: {
                ...selectedWorkspace,
                ...(change === "role"
                  ? { role: "member" as const }
                  : { id: "workspace-b" }),
              },
            });
      try {
        fireEvent.click(screen.getByRole("button", { name: "Confirm remove" }));
        expect(calls.some((call) => call.method === "DELETE")).toBe(false);
        expect(competitors.get("workspace-a")).toHaveLength(1);
      } finally {
        authoritative?.mockRestore();
      }
    },
  );

  it.each(["success", "error"] as const)(
    "does not let an older %s competitor read replace a newer mutation readback",
    async (staleOutcome) => {
      holdNextCompetitorRead = staleOutcome;
      renderClient(
        <>
          <div data-testid="stale-competitors">
            <CompetitorClient notify={vi.fn()} />
          </div>
          <div data-testid="active-competitors">
            <CompetitorClient notify={vi.fn()} />
          </div>
        </>,
      );
      const staleClient = within(screen.getByTestId("stale-competitors"));
      const activeClient = within(screen.getByTestId("active-competitors"));
      await waitFor(() => expect(releaseHeldCompetitorRead).toBeTruthy());
      expect(
        (
          staleClient.getByRole("button", {
            name: /^Add$/,
          }) as HTMLButtonElement
        ).disabled,
      ).toBe(true);
      await activeClient.findByText("No competitors yet");

      fireEvent.click(activeClient.getByRole("button", { name: /^Add$/ }));
      fireEvent.change(activeClient.getByLabelText("Name"), {
        target: { value: "Fresh mutation row" },
      });
      fireEvent.click(
        activeClient.getByRole("button", { name: "Add competitor" }),
      );
      await activeClient.findByText("Fresh mutation row");
      await staleClient.findByText("Fresh mutation row");

      await act(async () => releaseHeldCompetitorRead?.());
      await waitFor(() =>
        expect(staleClient.queryByText("Old workspace row")).toBeNull(),
      );
      expect(staleClient.getByText("Fresh mutation row")).toBeTruthy();
      expect(staleClient.queryByRole("alert")).toBeNull();
    },
  );

  it.each([0, 50])(
    "blocks direct form submission while a competitor reload is pending (bootstrap %ims)",
    async (latency) => {
      bootstrapDelay = latency;
      renderClient(<CompetitorClient notify={vi.fn()} />);
      await waitFor(() => {
        expect(screen.getByTestId("workspace-status").textContent).toBe(
          "ready",
        );
        expect(screen.queryByRole("alert")).toBeNull();
        expect(screen.queryByText("Loading competitors…")).toBeNull();
        expect(screen.getByText("No competitors yet")).toBeTruthy();
        expect(
          (screen.getByRole("button", { name: /^Add$/ }) as HTMLButtonElement)
            .disabled,
        ).toBe(false);
      });
      fireEvent.click(screen.getByRole("button", { name: /^Add$/ }));
      fireEvent.change(screen.getByLabelText("Name"), {
        target: { value: "Must not save during refresh" },
      });

      holdNextCompetitorRead = "success";
      act(() =>
        window.dispatchEvent(new Event("intelligence:competitors-changed")),
      );
      try {
        await waitFor(() => expect(releaseHeldCompetitorRead).toBeTruthy());
        expect(
          (
            screen.getByRole("button", {
              name: "Add competitor",
            }) as HTMLButtonElement
          ).disabled,
        ).toBe(true);
        const form = screen.getByRole("dialog").querySelector("form");
        expect(form).not.toBeNull();
        if (form) fireEvent.submit(form);
        expect(
          calls.some(
            (call) =>
              call.method === "POST" && call.path.endsWith("/competitors"),
          ),
        ).toBe(false);
      } finally {
        await act(async () => releaseHeldCompetitorRead?.());
      }
      await screen.findByText("No competitors yet");
    },
  );

  it("shows persisted Radar count/status and queues refresh only when capabilities allow it", async () => {
    competitors.set("workspace-a", [
      {
        id: radarCompetitorId,
        name: "Existing",
        website: null,
        description: "",
        metaPageId: "123456",
        version: 1,
      },
    ]);
    const notify = vi.fn();
    renderClient(<RadarClient notify={notify} />);
    await screen.findByText("1 active competitors · never researched");
    fireEvent.click(await screen.findByLabelText("Select Existing"));
    fireEvent.click(screen.getByLabelText("Use 1 Pilot research unit"));
    fireEvent.click(screen.getByRole("button", { name: "Refresh ads" }));
    await waitFor(() =>
      expect(
        calls.some(
          (call) =>
            call.method === "POST" && call.path.endsWith("/research-jobs"),
        ),
      ).toBe(true),
    );
    expect(notify).toHaveBeenCalledWith("Research request accepted.");
  });

  it("refreshes Radar after a competitor drawer mutation in the active workspace", async () => {
    const notify = vi.fn();
    renderClient(
      <>
        <CompetitorClient notify={notify} />
        <RadarClient notify={notify} />
      </>,
    );
    await screen.findByText("0 active competitors · no competitors");
    fireEvent.click(screen.getByRole("button", { name: /^Add$/ }));
    fireEvent.change(screen.getByLabelText("Name"), {
      target: { value: "Instant Radar" },
    });
    fireEvent.click(screen.getByRole("button", { name: "Add competitor" }));
    await screen.findByText("1 active competitors · never researched");
  });

  it("clears displayed Radar evidence and disables refresh when access is revoked", async () => {
    competitors.set("workspace-a", [
      {
        id: radarCompetitorId,
        name: "A",
        website: null,
        description: "",
        metaPageId: "123456789",
        version: 1,
      },
    ]);
    radarExcerpt = "Previously visible excerpt";
    renderClient(<RadarClient notify={vi.fn()} />);
    await screen.findByText("Previously visible excerpt");
    fireEvent.click(await screen.findByLabelText("Select A"));
    fireEvent.click(screen.getByLabelText("Use 1 Pilot research unit"));
    expect(
      (screen.getByRole("button", { name: "Refresh ads" }) as HTMLButtonElement)
        .disabled,
    ).toBe(false);

    failRadarAccess = true;
    act(() =>
      window.dispatchEvent(new Event("intelligence:competitors-changed")),
    );
    await waitFor(() =>
      expect(screen.queryByText("Previously visible excerpt")).toBeNull(),
    );
    expect(
      (screen.getByRole("button", { name: "Refresh ads" }) as HTMLButtonElement)
        .disabled,
    ).toBe(true);
  });

  it("does not restore an older same-workspace response after a newer redaction snapshot", async () => {
    competitors.set("workspace-a", [
      {
        id: radarCompetitorId,
        name: "Existing",
        website: null,
        description: "",
        metaPageId: "123456",
        version: 1,
      },
    ]);
    radarExcerpt = "Pre-redaction excerpt";
    renderClient(<RadarClient notify={vi.fn()} />);
    await screen.findByText("Pre-redaction excerpt");

    holdNextRadarRead = true;
    act(() =>
      window.dispatchEvent(new Event("intelligence:competitors-changed")),
    );
    await waitFor(() => expect(releaseHeldRadar).toBeTruthy());
    radarExcerpt = null;
    act(() =>
      window.dispatchEvent(new Event("intelligence:competitors-changed")),
    );
    await waitFor(() =>
      expect(screen.queryByText("Pre-redaction excerpt")).toBeNull(),
    );

    await act(async () => releaseHeldRadar?.());
    expect(screen.queryByText("Pre-redaction excerpt")).toBeNull();
  });

  it.each([
    [0, 0],
    [50, 0],
    [0, 50],
    [50, 50],
  ])(
    "keeps audience edits as a draft until one atomic Done and supports discard (bootstrap %ims, audience read %ims)",
    async (bootstrapLatency, audienceLatency) => {
      bootstrapDelay = bootstrapLatency;
      audienceReadDelay = audienceLatency;
      const notify = vi.fn();
      renderClient(<AudienceClient notify={notify} />);
      // The form briefly appears after the pre-bootstrap request is rejected.
      // Wait for the authenticated audience read before making draft edits.
      await waitFor(() => {
        expect(screen.getByTestId("workspace-status").textContent).toBe(
          "ready",
        );
        expect(screen.queryByRole("alert")).toBeNull();
        expect(
          (screen.getByLabelText("New audience") as HTMLInputElement).disabled,
        ).toBe(false);
      });
      fireEvent.change(screen.getByLabelText("New audience"), {
        target: { value: "Working draft" },
      });
      fireEvent.click(screen.getByRole("button", { name: /^Add$/ }));
      expect(
        (screen.getByLabelText("Audience name") as HTMLInputElement).value,
      ).toBe("Working draft");
      fireEvent.click(screen.getByRole("button", { name: "Discard" }));
      expect(screen.queryByLabelText("Audience name")).toBeNull();
      expect(
        calls.some(
          (call) => call.method === "PUT" && call.path.endsWith("/audiences"),
        ),
      ).toBe(false);

      fireEvent.change(screen.getByLabelText("New audience"), {
        target: { value: "Audience one" },
      });
      fireEvent.click(screen.getByRole("button", { name: /^Add$/ }));
      fireEvent.change(screen.getByLabelText("New audience"), {
        target: { value: "Audience two" },
      });
      fireEvent.click(screen.getByRole("button", { name: /^Add$/ }));
      fireEvent.click(screen.getByRole("button", { name: "Done" }));
      await waitFor(() =>
        expect(
          calls.filter(
            (call) => call.method === "PUT" && call.path.endsWith("/audiences"),
          ),
        ).toHaveLength(1),
      );
      expect(
        JSON.parse(
          calls.find((call) => call.method === "PUT")?.body ?? "{}",
        ).items.map((item: { name: string }) => item.name),
      ).toEqual(["Audience one", "Audience two"]);
      await waitFor(() =>
        expect(notify).toHaveBeenCalledWith("Audiences saved"),
      );
    },
  );

  it("discards a late workspace-A response after switching to workspace B", async () => {
    holdWorkspaceA = true;
    renderClient(<CompetitorClient notify={vi.fn()} />);
    await waitFor(() => expect(releaseWorkspaceA).toBeTruthy());
    fireEvent.click(screen.getByRole("button", { name: /Switch workspace/ }));
    await screen.findByText("No competitors yet");
    expect(screen.queryByText("Old workspace row")).toBeNull();
    holdWorkspaceA = false;
    await act(() => releaseWorkspaceA?.());
    await waitFor(() =>
      expect(screen.queryByText("Old workspace row")).toBeNull(),
    );
  });

  it("polls an active job every three seconds and clears polling at terminal state", async () => {
    vi.useFakeTimers({ toFake: ["setInterval", "clearInterval", "Date"] });
    competitors.set("workspace-a", [
      {
        id: radarCompetitorId,
        name: "Existing",
        website: null,
        description: "",
        metaPageId: "123456",
        version: 1,
      },
    ]);
    radarProgress = "running";
    renderClient(<RadarClient notify={vi.fn()} />);
    await screen.findByText("1 active competitors · queued");
    expect(radarReads).toBe(1);
    await act(async () => {
      await vi.advanceTimersByTimeAsync(3_000);
    });
    await screen.findByText("1 active competitors · zero results");
    expect(radarReads).toBe(2);
    await act(async () => {
      await vi.advanceTimersByTimeAsync(27_000);
    });
    expect(radarReads).toBe(3);
    vi.useRealTimers();
  });
});
