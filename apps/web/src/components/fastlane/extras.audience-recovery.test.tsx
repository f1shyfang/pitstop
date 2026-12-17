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
import { Extras } from "./extras";

const h = vi.hoisted(() => ({
  request: vi.fn(),
  workspace: {
    status: "ready",
    actor: { id: "actor-a" },
    selectedWorkspace: { id: "workspace-a", role: "owner" },
    generation: 1,
  },
}));
vi.mock("@/components/providers/workspace-provider", () => ({
  useWorkspace: () => ({ ...h.workspace, current: () => h.workspace }),
}));
vi.mock("@/modules/creative/client/workspace-client", () => ({
  useWorkspace: () => ({
    status: h.workspace.status,
    actorId: h.workspace.actor.id,
    id: h.workspace.selectedWorkspace.id,
    generation: h.workspace.generation,
  }),
}));
vi.mock("@/lib/client/api-fetch", async (original) => ({
  ...(await original<object>()),
  useWorkspaceApi: () => ({ request: h.request }),
}));
vi.mock("@/modules/intelligence/presentation/client", async (original) => ({
  ...(await original<object>()),
  RadarClient: () => null,
}));
vi.mock("@/modules/intelligence/presentation/manual-evidence", () => ({
  ManualEvidenceClient: () => null,
}));
vi.mock("@/modules/intelligence/presentation/manual-insights", () => ({
  ManualInsightsClient: () => null,
}));
vi.mock("@/modules/intelligence/presentation/public-source-research", () => ({
  PublicSourceResearchClient: () => null,
}));
const row = {
  id: "10000000-0000-4000-8000-000000000001",
  name: "Saved audience",
  description: "Saved description",
  version: 1,
  position: 0,
};
beforeEach(() => {
  h.request.mockReset();
  h.request.mockResolvedValue({ setVersion: 1, items: [row] });
  h.workspace = {
    status: "ready",
    actor: { id: "actor-a" },
    selectedWorkspace: { id: "workspace-a", role: "owner" },
    generation: 1,
  };
});
afterEach(cleanup);
const click = (name: string) =>
  fireEvent.click(screen.getByRole("button", { name }));
async function open() {
  const view = render(<Extras path="/radar" notify={vi.fn()} />);
  screen.getByRole("button", { name: "Research audiences" }).focus();
  click("Research audiences");
  await screen.findByDisplayValue(row.name);
  return view;
}
it.each(["Escape", "Close", "Close dialog"])(
  "requires explicit staged discard through actual %s dismissal",
  async (method) => {
    await open();
    fireEvent.change(screen.getByLabelText("Audience description"), {
      target: { value: "Private staged description" },
    });
    if (method === "Escape") fireEvent.keyDown(document, { key: "Escape" });
    else click(method);
    expect(
      screen.getByRole("dialog", { name: "Research audiences" }),
    ).toBeTruthy();
    await screen.findByRole("button", {
      name: "Close and discard audience edits",
    });
    expect(h.request.mock.calls.some(([, init]) => init?.method)).toBe(false);
    click("Keep editing audiences");
    expect(screen.getByDisplayValue("Private staged description")).toBeTruthy();
    click("Discard");
    fireEvent.keyDown(document, { key: "Escape" });
    await waitFor(() =>
      expect(
        screen.queryByRole("dialog", { name: "Research audiences" }),
      ).toBeNull(),
    );
    expect(document.activeElement).toBe(
      screen.getByRole("button", { name: "Research audiences" }),
    );
  },
);
it("protects an in-flight save and requires a separate dismissal decision after its lost reply", async () => {
  let fail!: (reason: Error) => void;
  h.request.mockImplementation(async (_path, init) =>
    init?.method === "PUT"
      ? new Promise((_, reject) => {
          fail = reject;
        })
      : { setVersion: 1, items: [row] },
  );
  await open();
  fireEvent.change(screen.getByLabelText("Audience name"), {
    target: { value: "Pending private audience" },
  });
  click("Done");
  fireEvent.keyDown(document, { key: "Escape" });
  expect(
    screen.getByRole("dialog", { name: "Research audiences" }),
  ).toBeTruthy();
  expect(
    screen.queryByRole("button", { name: "Close and discard audience edits" }),
  ).toBeNull();
  await act(async () => fail(Error("Lost save reply")));
  await screen.findByText(/could not be confirmed/);
  fireEvent.keyDown(document, { key: "Escape" });
  await screen.findByText(/closing.*exact retry|exact retry.*closing/i);
  click("Close and discard audience edits");
  await waitFor(() =>
    expect(
      screen.queryByRole("dialog", { name: "Research audiences" }),
    ).toBeNull(),
  );
  expect(
    h.request.mock.calls.filter(([, init]) => init?.method === "PUT"),
  ).toHaveLength(1);
  click("Research audiences");
  await screen.findByDisplayValue(row.name);
  expect(screen.queryByText(/could not be confirmed/)).toBeNull();
  expect(
    h.request.mock.calls.filter(([, init]) => init?.method === "PUT"),
  ).toHaveLength(1);
});
