// @vitest-environment jsdom
import { cleanup, fireEvent, render, screen } from "@testing-library/react";
import { afterEach, describe, expect, it, vi } from "vitest";
import { Extras } from "./extras";

const workspace = {
  status: "ready",
  actor: { id: "actor-1" },
  selectedWorkspace: { id: "workspace-1", role: "owner" },
  generation: 1,
};

vi.mock("@/components/providers/workspace-provider", () => ({
  useWorkspace: () => workspace,
}));
vi.mock("@/modules/creative/client/workspace-client", () => ({
  useWorkspace: () => ({
    status: workspace.status,
    actorId: workspace.actor.id,
    id: workspace.selectedWorkspace.id,
    generation: workspace.generation,
  }),
}));
vi.mock("@/modules/intelligence/presentation/client", () => ({
  AudienceClient: () => <p>Audience editor</p>,
  RadarClient: () => <p>Radar content</p>,
}));
vi.mock("./brand", () => ({
  Competitors: () => <p>Competitor editor</p>,
}));

afterEach(() => {
  cleanup();
});

describe("Radar research audience entrypoint", () => {
  it("opens and closes its own drawer while preserving competitor controls", () => {
    render(<Extras path="/radar" notify={vi.fn()} />);

    expect(screen.getByRole("button", { name: "Your competitors" })).toBeTruthy();
    expect(screen.getByRole("button", { name: /Add competitor/ })).toBeTruthy();
    fireEvent.click(screen.getByRole("button", { name: "Research audiences" }));
    expect(screen.getByRole("dialog", { name: "Research audiences" })).toBeTruthy();
    expect(screen.getByText("Audience editor")).toBeTruthy();
    fireEvent.click(screen.getByRole("button", { name: "Close" }));
    expect(screen.queryByRole("dialog", { name: "Research audiences" })).toBeNull();

    fireEvent.click(screen.getByRole("button", { name: "Your competitors" }));
    expect(screen.getByRole("dialog", { name: "Your competitors" })).toBeTruthy();
    expect(screen.getByText("Competitor editor")).toBeTruthy();
  });
});
