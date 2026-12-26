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

function mountCampaign(
  status: number,
  inaccessible: "campaign" | "audiences" | "angles" = "campaign",
) {
  const member = {
    id: "primary",
    name: "Primary",
    role: inaccessible === "audiences" ? "member" : "owner",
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
            currentStep: 1,
            audienceId: inaccessible === "angles" ? "archived" : null,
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
    if (path === "/api/planning/audiences?workspaceId=primary") {
      if (inaccessible === "audiences")
        return Response.json(
          { error: { code: "FORBIDDEN", message: "Owner required." } },
          { status },
        );
      return Response.json({ data: { items: [] } });
    }
    if (path === "/api/planning/angles?audienceId=archived&workspaceId=primary")
      return Response.json(
        { error: { code: "NOT_FOUND", message: "Audience not found." } },
        { status },
      );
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
  it.each([
    ["audiences", 403, "Audience details are unavailable right now."],
    ["angles", 404, "Audience not found."],
  ] as const)(
    "keeps the authorized draft visible when %s cannot load",
    async (resource, status, message) => {
      const calls = mountCampaign(status, resource);
      await screen.findByText(message);
      expect(
        screen.getByRole("heading", {
          name: "Choose an audience and five distinct angles",
        }),
      ).toBeTruthy();
      expect(calls).toMatchObject({ bootstraps: 2, campaigns: 1 });
    },
  );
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
