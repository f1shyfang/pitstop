// @vitest-environment jsdom
import {
  cleanup,
  fireEvent,
  render,
  screen,
  waitFor,
} from "@testing-library/react";
import { afterEach, describe, expect, it, vi } from "vitest";
import {
  useWorkspace,
  WorkspaceProvider,
} from "@/components/providers/workspace-provider";
import { Strategy } from "./strategy";

vi.mock("@clerk/nextjs", () => ({
  useAuth: () => ({
    isLoaded: true,
    isSignedIn: true,
    userId: "user",
    sessionId: "session",
  }),
  useClerk: () => ({ signOut: vi.fn() }),
}));
vi.mock("next/navigation", () => ({ useRouter: () => ({ push: vi.fn() }) }));
vi.mock("@/modules/publishing/client/calendar-client", () => ({
  CalendarClient: () => null,
}));

vi.mock("@/modules/planning/presentation/campaign-research-panel", () => ({
  CampaignResearchPanel: () => null,
}));

function CampaignRoute() {
  const workspace = useWorkspace();
  if (workspace.status !== "ready") return null;
  if (!workspace.selectedWorkspace) return <p>No workspace selected</p>;
  return (
    <Strategy
      key={workspace.generation}
      path="/strategy/campaign/missing"
      notify={vi.fn()}
    />
  );
}

// Valid IDs mount suggestion history alongside the angle list.
const archived = "20000000-0000-4000-8000-000000000001";
const replacement = "20000000-0000-4000-8000-000000000002";

function mountCampaign(
  status: number,
  inaccessible: "campaign" | "audiences" | "angles" | "accounts" = "campaign",
) {
  const member = {
    id: "primary",
    name: "Primary",
    role: inaccessible === "campaign" ? "owner" : "member",
    joinedAt: "2026-01-01T00:00:00Z",
  };
  const calls = { bootstraps: 0, campaigns: 0, member: true };
  vi.stubGlobal("fetch", async (path: string) => {
    if (path === "/api/identity/bootstrap") {
      calls.bootstraps++;
      // Bound the test even if a missing campaign causes a remount loop.
      if (calls.bootstraps > 3) throw Error("Repeated workspace bootstrap");
      return Response.json({
        data: {
          actor: { id: "actor" },
          workspaces: calls.member ? [member] : [],
          selectedWorkspaceId: calls.member ? member.id : null,
          nextWorkspaceCursor: null,
          preferenceVersion: 1,
        },
      });
    }
    if (path === "/api/planning/campaigns/missing?workspaceId=primary") {
      calls.campaigns++;
      if (inaccessible !== "campaign")
        return Response.json({
          data: {
            id: "missing",
            version: 1,
            state: "draft",
            currentStep: inaccessible === "accounts" ? 3 : 1,
            channel: inaccessible === "accounts" ? "organic" : null,
            audienceId: inaccessible === "angles" ? archived : null,
            angleIds: [],
            accountRefs: [],
          },
        });
      return Response.json(
        {
          error: {
            code: status === 404 ? "NOT_FOUND" : "FORBIDDEN",
            message: "Campaign inaccessible.",
          },
        },
        { status },
      );
    }
    if (path === "/api/planning/accounts?kind=organic&workspaceId=primary")
      return Response.json(
        { error: { code: "NOT_FOUND", message: "Account inaccessible." } },
        { status },
      );
    if (path === "/api/planning/audiences?workspaceId=primary") {
      if (inaccessible === "audiences")
        return Response.json(
          { error: { code: "FORBIDDEN", message: "Owner required." } },
          { status },
        );
      return Response.json({
        data: {
          items: [
            {
              id: replacement,
              label: "Local customers",
              active: true,
              version: 1,
            },
          ],
        },
      });
    }
    if (
      path ===
        `/api/planning/angles?audienceId=${archived}&workspaceId=primary` ||
      path ===
        `/api/planning/angle-suggestions?audienceId=${archived}&workspaceId=primary`
    )
      return Response.json(
        { error: { code: "NOT_FOUND", message: "Audience not found." } },
        { status },
      );
    if (
      path ===
        `/api/planning/angles?audienceId=${replacement}&workspaceId=primary` ||
      path ===
        `/api/planning/angle-suggestions?audienceId=${replacement}&workspaceId=primary`
    )
      return Response.json({ data: { items: [], nextCursor: null } });
    if (path === "/api/planning/objective?workspaceId=primary")
      return Response.json({ data: null });
    throw Error(`Unexpected route ${path}`);
  });
  render(
    <WorkspaceProvider>
      <CampaignRoute />
    </WorkspaceProvider>,
  );
  return calls;
}
afterEach(() => {
  cleanup();
  vi.unstubAllGlobals();
});
describe("Direct campaign access with mounted workspace membership", () => {
  it("keeps the authorized draft visible when audiences cannot load", async () => {
    const calls = mountCampaign(403, "audiences");
    await screen.findByText("Audience details are unavailable right now.");
    expect(
      screen.getByRole("heading", {
        name: "Choose an audience and five distinct angles",
      }),
    ).toBeTruthy();
    expect(calls).toMatchObject({ bootstraps: 2, campaigns: 1 });
  });

  it("lets a member replace an archived audience after angles and suggestion history both return 404", async () => {
    const calls = mountCampaign(404, "angles");
    await screen.findByText("Audience not found.");
    await screen.findByText(
      "Angle request history could not be loaded. Refresh history.",
    );
    const audience = screen.getByRole("combobox", { name: "Audience" });
    fireEvent.change(audience, { target: { value: replacement } });
    await screen.findByText("No saved angle requests for this audience.");
    expect(audience).toHaveProperty("value", replacement);
    expect(screen.queryByText("Audience not found.")).toBeNull();
    expect(calls).toMatchObject({ bootstraps: 3, campaigns: 1 });
  });

  it("rechecks membership after account lookup denial and drops the draft on removal", async () => {
    const calls = mountCampaign(404, "accounts");
    await screen.findByText(/Organic accounts are unavailable/);
    await waitFor(() => expect(calls.bootstraps).toBe(2));
    expect(calls.campaigns).toBe(1);
    calls.member = false;
    fireEvent.click(
      screen.getByRole("button", { name: "Refresh account choices" }),
    );
    await screen.findByText("No workspace selected");
    expect(calls).toMatchObject({ bootstraps: 3, campaigns: 1 });
    expect(screen.queryByText("Choose real connected accounts")).toBeNull();
  });

  it.each([403, 404])(
    "rechecks membership once after %i and removes the route if membership is lost on retry",
    async (status) => {
      const calls = mountCampaign(status);
      await screen.findByRole("heading", { name: "Campaign unavailable" });
      await waitFor(() => expect(calls.bootstraps).toBe(2));
      expect(calls.campaigns).toBe(1);
      expect(screen.getByRole("alert").textContent).toBe(
        "Campaign inaccessible.",
      );
      calls.member = false;
      fireEvent.click(screen.getByRole("button", { name: "Try again" }));
      await screen.findByText("No workspace selected");
      expect(calls).toMatchObject({ bootstraps: 3, campaigns: 2 });
      expect(screen.queryByText("Campaign unavailable")).toBeNull();
    },
  );
});
