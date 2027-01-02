// @vitest-environment jsdom
import {
  cleanup,
  fireEvent,
  render,
  screen,
  waitFor,
} from "@testing-library/react";
import { afterEach, expect, it, vi } from "vitest";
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

function Route({ id }: { id: string }) {
  const identity = useWorkspace();
  if (identity.status !== "ready") return null;
  if (!identity.selectedWorkspace) return <p>Access lost</p>;
  return (
    <Strategy
      key={identity.generation}
      path={`/strategy/campaign/${id}`}
      notify={vi.fn()}
    />
  );
}
const click = (name: string) =>
  fireEvent.click(screen.getByRole("button", { name }));
const captions = () => screen.getByRole("switch", { name: "Spoken captions" });
function checkChoices(edited: boolean) {
  for (const name of edited ? ["slideshow", "twice_daily"] : ["mix", "daily"])
    expect(
      screen.getByRole("button", { name }).getAttribute("aria-pressed"),
    ).toBe("true");
  expect(captions().getAttribute("aria-checked")).toBe(String(!edited));
}
async function setup() {
  const scope = {
    actor: "actor",
    workspace: "workspace",
    joinedAt: "original",
    member: true,
    role: "member",
  };
  const draft = {
    version: 1,
    state: "draft",
    currentStep: 4,
    channel: "organic",
    format: "mix",
    pace: "daily",
    spokenCaptions: true,
    angleIds: [],
    accountRefs: [],
    objectiveText: "original",
  };
  const writes: unknown[] = [];
  vi.stubGlobal("fetch", async (path: string, init: RequestInit) => {
    const ok = (data: unknown) => Response.json({ data });
    const route = path.split("?")[0];
    if (route === "/api/identity/bootstrap")
      return ok({
        actor: { id: scope.actor },
        workspaces: scope.member
          ? [
              {
                id: scope.workspace,
                name: "Primary",
                role: scope.role,
                joinedAt: scope.joinedAt,
              },
            ]
          : [],
        selectedWorkspaceId: scope.member ? scope.workspace : null,
        nextWorkspaceCursor: null,
        preferenceVersion: 1,
      });
    if (route === "/api/planning/objective") return ok(null);
    if (
      route === "/api/planning/accounts" ||
      route === "/api/planning/audiences"
    )
      return ok({ items: [] });
    const id = route.split("/")[4];
    if (route.endsWith("/research"))
      return ok({
        campaignId: id,
        campaignVersion: draft.version,
        researchEpoch: 1,
        use: null,
      });
    if (route.startsWith("/api/planning/campaigns/")) {
      if (init.method === "PATCH") {
        const body = JSON.parse(String(init.body));
        writes.push(body);
        if (body.expectedVersion !== draft.version)
          return Response.json(
            {
              error: { code: "VERSION_CONFLICT", message: "Campaign changed." },
            },
            { status: 409 },
          );
        Object.assign(draft, body, { version: draft.version + 1 });
      }
      return ok({ id, ...draft });
    }
    throw Error(path);
  });
  const tree = (id: string) => (
    <WorkspaceProvider>
      <Route id={id} />
    </WorkspaceProvider>
  );
  const view = render(tree("draft"));
  await screen.findByText("Choose format and pace");
  click("slideshow");
  click("twice_daily");
  fireEvent.click(captions());
  checkChoices(true);
  return {
    scope,
    draft,
    writes,
    navigate: (id: string) => view.rerender(tree(id)),
  };
}
afterEach(() => {
  cleanup();
  vi.unstubAllGlobals();
});

it("keeps choices across focus and discards only on confirmation", async () => {
  const { writes } = await setup();
  fireEvent.focus(window);
  await screen.findByText(/Your unsaved choices/);
  checkChoices(true);
  expect(
    window.dispatchEvent(new Event("beforeunload", { cancelable: true })),
  ).toBe(false);
  await screen.findByText(/Research epoch/);
  click("Reload current campaign");
  click("Keep editing");
  checkChoices(true);
  click("Reload current campaign");
  click("Discard and reload");
  await waitFor(() => checkChoices(false));
  expect(
    window.dispatchEvent(new Event("beforeunload", { cancelable: true })),
  ).toBe(true);
  fireEvent.focus(window);
  await screen.findByText("Choose format and pace");
  checkChoices(false);
  expect(writes).toHaveLength(0);
});
it("recovers after a 409 and saves against fresh data only on request", async () => {
  const { draft, writes } = await setup();
  draft.version++;
  draft.objectiveText = "new objective";
  click("Save and continue");
  await screen.findByText(/Campaign changed. Choose Reload/);
  click("Reload current campaign");
  click("Reload and keep my choices");
  await screen.findByText(/Your unsaved choices/);
  checkChoices(true);
  expect(writes).toHaveLength(1);
  click("Save and continue");
  await screen.findByText("Review your draft");
  expect(writes[1]).toMatchObject({
    expectedVersion: 2,
    objectiveText: "new objective",
    format: "slideshow",
    pace: "twice_daily",
    spokenCaptions: false,
  });
  expect(
    window.dispatchEvent(new Event("beforeunload", { cancelable: true })),
  ).toBe(true);
});
it.each(["actor", "workspace", "joinedAt", "role"] as const)(
  "drops edits when %s changes",
  async (field) => {
    const { scope } = await setup();
    scope[field] = field === "role" ? "owner" : "other";
    fireEvent.focus(window);
    await screen.findByText("Choose format and pace");
    checkChoices(false);
  },
);
it("forgets the draft on membership loss even if access returns", async () => {
  const { scope } = await setup();
  scope.member = false;
  fireEvent.focus(window);
  await screen.findByText("Access lost");
  scope.member = true;
  fireEvent.focus(window);
  await screen.findByText("Choose format and pace");
  checkChoices(false);
});
it("does not carry choices into another campaign", async () => {
  const { navigate } = await setup();
  navigate("other");
  await screen.findByText("Choose format and pace");
  checkChoices(false);
});

it("takes newer saved values for choices the user did not change", async () => {
  const { draft } = await setup();
  click("daily");
  draft.pace = "three_weekly";
  draft.version++;
  fireEvent.focus(window);
  await screen.findByText(/Your unsaved choices/);
  expect(
    screen
      .getByRole("button", { name: "three_weekly" })
      .getAttribute("aria-pressed"),
  ).toBe("true");
  expect(captions().getAttribute("aria-checked")).toBe("false");
});
