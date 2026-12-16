// @vitest-environment jsdom
import {
  cleanup,
  fireEvent,
  render,
  screen,
  within,
} from "@testing-library/react";
import { afterEach, describe, expect, it, vi } from "vitest";
import { ApiError } from "@/lib/client/api-fetch";
import { Extras } from "./extras";

const fixture = vi.hoisted(() => ({
  request: vi.fn(
    async (_path: string, _init?: RequestInit): Promise<unknown> => [],
  ),
  workspace: {
    status: "ready",
    actor: { id: "actor-1" },
    selectedWorkspace: { id: "workspace-1", role: "owner" },
    generation: 1,
  },
}));

vi.mock("@/components/providers/workspace-provider", () => ({
  useWorkspace: () => ({ ...fixture.workspace, current: currentWorkspace }),
}));
vi.mock("@/modules/creative/client/workspace-client", () => ({
  useWorkspace: () => ({
    status: fixture.workspace.status,
    actorId: fixture.workspace.actor?.id,
    id: fixture.workspace.selectedWorkspace?.id,
    generation: fixture.workspace.generation,
  }),
}));
vi.mock("@/modules/intelligence/presentation/client", async () => {
  const { useState } = await import("react");
  return {
    AudienceClient: () => {
      const [draft, setDraft] = useState("Initial audience draft");
      return (
        <label>
          Audience editor
          <input
            aria-label="Audience draft"
            value={draft}
            onChange={(event) => setDraft(event.target.value)}
          />
        </label>
      );
    },
    RadarClient: () => <p>Radar content</p>,
  };
});
const currentWorkspace = () => fixture.workspace;
vi.mock("@/lib/client/api-fetch", async (original) => ({
  ...(await original<typeof import("@/lib/client/api-fetch")>()),
  useWorkspaceApi: () => ({ request: fixture.request }),
}));
vi.mock("./brand", () => ({
  Competitors: () => <p>Competitor editor</p>,
}));
vi.mock("./support-panel", () => ({
  SupportPanel: () => <p>Support panel boundary</p>,
}));
vi.mock("@/modules/performance/client/AnalyticsDashboard", () => ({
  AnalyticsDashboard: () => <p>Analytics content</p>,
}));

afterEach(() => {
  cleanup();
  fixture.request.mockReset();
  fixture.workspace = {
    status: "ready",
    actor: { id: "actor-1" },
    selectedWorkspace: { id: "workspace-1", role: "owner" },
    generation: 1,
  };
});

describe("Radar research audience entrypoint", () => {
  it("opens and closes its own drawer while preserving competitor controls", () => {
    render(<Extras path="/radar" notify={vi.fn()} />);

    expect(
      screen.getByRole("button", { name: "Your competitors" }),
    ).toBeTruthy();
    expect(screen.getByRole("button", { name: /Add competitor/ })).toBeTruthy();
    expect(
      screen.getByRole("region", { name: "Manual evidence" }),
    ).toBeTruthy();
    fireEvent.click(screen.getByRole("button", { name: "Research audiences" }));
    expect(
      screen.getByRole("dialog", { name: "Research audiences" }),
    ).toBeTruthy();
    expect(screen.getByLabelText("Audience draft")).toBeTruthy();
    fireEvent.click(screen.getByRole("button", { name: "Close" }));
    expect(
      screen.queryByRole("dialog", { name: "Research audiences" }),
    ).toBeNull();

    fireEvent.click(screen.getByRole("button", { name: "Your competitors" }));
    expect(
      screen.getByRole("dialog", { name: "Your competitors" }),
    ).toBeTruthy();
    expect(screen.getByText("Competitor editor")).toBeTruthy();
  });

  it("shows the drawer only to a ready owner and drops drafts when its scope changes", () => {
    fixture.workspace.selectedWorkspace.role = "member";
    const { rerender } = render(<Extras path="/radar" notify={vi.fn()} />);
    expect(
      screen.queryByRole("button", { name: "Research audiences" }),
    ).toBeNull();

    expect(screen.queryByRole("button", { name: /Add competitor/ })).toBeNull();
    expect(
      screen.getByRole("button", { name: "Your competitors" }),
    ).toBeTruthy();

    fixture.workspace.selectedWorkspace.role = "owner";
    rerender(<Extras path="/radar" notify={vi.fn()} />);
    fireEvent.click(screen.getByRole("button", { name: "Research audiences" }));
    fireEvent.change(screen.getByLabelText("Audience draft"), {
      target: { value: "Private draft" },
    });

    fixture.workspace.selectedWorkspace.role = "member";
    rerender(<Extras path="/radar" notify={vi.fn()} />);
    expect(
      screen.queryByRole("dialog", { name: "Research audiences" }),
    ).toBeNull();

    fixture.workspace.selectedWorkspace.role = "owner";
    fixture.workspace.generation++;
    rerender(<Extras path="/radar" notify={vi.fn()} />);
    expect(
      screen.queryByRole("dialog", { name: "Research audiences" }),
    ).toBeNull();
    fireEvent.click(screen.getByRole("button", { name: "Research audiences" }));
    expect(screen.getByLabelText("Audience draft").getAttribute("value")).toBe(
      "Initial audience draft",
    );
  });

  it("hides the owner entrypoint while workspace status is loading", () => {
    fixture.workspace.status = "loading";
    render(<Extras path="/radar" notify={vi.fn()} />);
    expect(
      screen.queryByRole("button", { name: "Research audiences" }),
    ).toBeNull();
  });

  it("shows referrals as a static pilot deferral", () => {
    const notify = vi.fn();
    render(<Extras path="/refer" notify={notify} />);
    expect(
      screen.getByRole("heading", {
        name: "Referrals are deferred during the pilot",
      }),
    ).toBeTruthy();
    expect(
      screen.getByText(
        "Referral links, payments, and commissions are not part of the pilot.",
      ),
    ).toBeTruthy();
    expect(screen.queryByRole("link")).toBeNull();
    expect(screen.queryByRole("button")).toBeNull();
    expect(notify).not.toHaveBeenCalled();
  });

  it("delegates only /support and does not read or write support drafts on other pages", () => {
    const getSpy = vi.spyOn(Storage.prototype, "getItem");
    const setSpy = vi.spyOn(Storage.prototype, "setItem");
    const view = render(<Extras path="/radar" notify={vi.fn()} />);
    expect(screen.queryByText("Support panel boundary")).toBeNull();
    view.rerender(<Extras path="/analytics" notify={vi.fn()} />);
    expect(screen.queryByText("Support panel boundary")).toBeNull();
    expect(
      screen.queryByRole("region", { name: "Manual evidence" }),
    ).toBeNull();
    view.rerender(<Extras path="/refer" notify={vi.fn()} />);
    expect(screen.queryByText("Support panel boundary")).toBeNull();
    expect(getSpy).not.toHaveBeenCalled();
    expect(setSpy).not.toHaveBeenCalled();

    view.rerender(<Extras path="/support" notify={vi.fn()} />);
    expect(screen.getByText("Support panel boundary")).toBeTruthy();
    expect(getSpy).not.toHaveBeenCalled();
    expect(setSpy).not.toHaveBeenCalled();
  });
});

it.each(["manual removal", "redacted receipt"])(
  "clears both Radar panels after %s",
  async (scenario) => {
    const source = {
      id: "11111111-1111-4111-8111-111111111111",
      kind: "manual_customer",
      origin: "manual",
      sourceClass: "manual_observation",
      excerpt: "Private source statement",
      current_revision: 1,
      version: 1,
    };
    const insight = {
      id: "22222222-2222-4222-8222-222222222222",
      kind: "customer",
      derivation: "manual",
      title: "Interpretation",
      body: "Private derived statement",
      status: "draft",
      version: 1,
      sources: [{ evidence_id: source.id, revision: 1 }],
    };
    let removed = false;
    fixture.request.mockImplementation(async (path, init) => {
      if (path.endsWith("/capabilities"))
        return { research: { privacy: true } };
      if (init?.method === "DELETE") {
        removed = true;
        return { localComplete: true, pendingDestinations: [] };
      }
      if (init?.method === "PATCH") {
        removed = true;
        throw new ApiError("CONFLICT", "Unavailable", 409, {
          receipt: "redacted",
        });
      }
      if (path.endsWith("/insights")) return removed ? [] : [insight];
      if (path.endsWith("/evidence")) return removed ? [] : [source];
      if (path.endsWith(source.id)) return source;
      if (path.endsWith(insight.id)) return insight;
      throw Error("Unexpected Radar request");
    });
    render(<Extras path="/radar" notify={vi.fn()} />);
    const sources = within(
      screen.getByRole("region", { name: "Manual evidence" }),
    );
    const insights = within(
      screen.getByRole("region", { name: "Customer insights" }),
    );
    await sources.findByText("Private source statement");
    fireEvent.click(
      await insights.findByRole("button", { name: "Open insight" }),
    );
    await insights.findByText("Private derived statement");
    if (scenario === "manual removal") {
      fireEvent.click(sources.getByRole("button", { name: "Redact evidence" }));
      fireEvent.click(
        await sources.findByRole("button", { name: "Confirm redaction" }),
      );
    } else {
      fireEvent.click(insights.getByRole("button", { name: "Accept insight" }));
      fireEvent.click(
        await insights.findByRole("button", { name: "Confirm acceptance" }),
      );
    }
    await sources.findByText("No recent manual evidence.");
    await insights.findByText("No recent customer insights.");
    expect(screen.queryByText(/Private source statement/)).toBeNull();
    expect(screen.queryByText("Private derived statement")).toBeNull();
    expect(screen.queryByText("Interpretation")).toBeNull();
  },
);
