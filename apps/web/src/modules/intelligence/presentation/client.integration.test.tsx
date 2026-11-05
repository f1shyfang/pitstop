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
import {
  useWorkspace,
  WorkspaceProvider,
} from "@/components/providers/workspace-provider";
import { AudienceClient, CompetitorClient, RadarClient } from "./client";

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
let holdNextCompetitorRead: "success" | "error" | null = null;
let releaseHeldCompetitorRead: (() => void) | null = null;
let holdWorkspaceA = false;
let releaseWorkspaceA: (() => void) | null = null;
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
  holdNextCompetitorRead = null;
  releaseHeldCompetitorRead = null;
  holdWorkspaceA = false;
  releaseWorkspaceA = null;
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
          ...JSON.parse(body),
          description: "",
          version: 1,
        };
        competitors.get(workspaceId)?.push(item);
        return response(item, 201);
      }
      if (path.includes("/competitors/") && method === "PATCH") {
        const id = path.split("/").at(-1);
        const rows = competitors.get(workspaceId) ?? [];
        const index = rows.findIndex((item) => item.id === id);
        rows[index] = { ...rows[index], ...JSON.parse(body), version: 2 };
        return response(rows[index]);
      }
      if (path.includes("/competitors/") && method === "DELETE") {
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
      if (path.endsWith("/radar")) {
        radarReads++;
        const running = radarProgress === "running" && radarReads === 1;
        const radarSnapshot = {
          generation: radarReads,
          status: running ? "queued" : "observations",
          activeCompetitorCount: competitors.get(workspaceId)?.length ?? 0,
          newestRefresh: running ? { id: "job-1", state: "running" } : null,
          observations: radarExcerpt
            ? [
                {
                  id: "observation-1",
                  excerpt: radarExcerpt,
                  reference_url: "https://example.test/source",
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
            meta: true,
            billing: true,
            durableWorker: true,
            privacy: true,
            unavailableReasons: [],
          },
        });
      return response({});
    }),
  );
});
afterEach(() => cleanup());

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
    await screen.findByText("No competitors yet");
    expect(calls.some((call) => call.method === "DELETE")).toBe(true);
  });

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
      // A pre-bootstrap rejected read also renders the empty list. Wait for the
      // authenticated initial read, otherwise its reload can close this form.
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
        id: "c-1",
        name: "Existing",
        website: null,
        description: "",
        metaPageId: null,
        version: 1,
      },
    ]);
    const notify = vi.fn();
    renderClient(<RadarClient notify={notify} />);
    await screen.findByText("1 active competitors · observations");
    fireEvent.click(screen.getByRole("button", { name: "Refresh ads" }));
    await waitFor(() =>
      expect(
        calls.some(
          (call) =>
            call.method === "POST" && call.path.endsWith("/research-jobs"),
        ),
      ).toBe(true),
    );
    expect(notify).toHaveBeenCalledWith("Competitor research queued");
  });

  it("refreshes Radar after a competitor drawer mutation in the active workspace", async () => {
    const notify = vi.fn();
    renderClient(
      <>
        <CompetitorClient notify={notify} />
        <RadarClient notify={notify} />
      </>,
    );
    await screen.findByText("0 active competitors · observations");
    fireEvent.click(screen.getByRole("button", { name: /^Add$/ }));
    fireEvent.change(screen.getByLabelText("Name"), {
      target: { value: "Instant Radar" },
    });
    fireEvent.click(screen.getByRole("button", { name: "Add competitor" }));
    await screen.findByText("1 active competitors · observations");
  });

  it("clears displayed Radar evidence and disables refresh when access is revoked", async () => {
    competitors.set("workspace-a", [
      {
        id: "competitor-a",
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
    radarProgress = "running";
    renderClient(<RadarClient notify={vi.fn()} />);
    await screen.findByText("0 active competitors · queued");
    expect(radarReads).toBe(1);
    await act(async () => {
      await vi.advanceTimersByTimeAsync(3_000);
    });
    await screen.findByText("0 active competitors · observations");
    expect(radarReads).toBe(2);
    await act(async () => {
      await vi.advanceTimersByTimeAsync(27_000);
    });
    expect(radarReads).toBe(3);
    vi.useRealTimers();
  });
});
