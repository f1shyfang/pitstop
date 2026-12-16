// @vitest-environment jsdom
import {
  act,
  cleanup,
  fireEvent,
  render,
  screen,
  within,
} from "@testing-library/react";
import type * as React from "react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type { PilotMeterSnapshot } from "../application/pilot-ports";
import type { PilotSummaryDto } from "../presentation/pilot-summary";
import { PilotAccountStatus, PilotUsagePanel } from "./PilotUsage";

const fixture = vi.hoisted(() => ({
  request: vi.fn(),
  state: {
    status: "ready",
    actor: { id: "reader-a" },
    selectedWorkspace: { id: "workspace-a", name: "Studio A" },
    generation: 1,
  },
}));
vi.mock("@/components/providers/workspace-provider", () => ({
  useWorkspace: () => ({ ...fixture.state, current: () => fixture.state }),
}));
vi.mock("@/lib/client/api-fetch", () => ({
  useWorkspaceApi: () => ({ request: fixture.request }),
}));
vi.mock("next/link", () => ({
  default: ({
    href,
    children,
  }: {
    href: string;
    children: React.ReactNode;
  }) => <a href={href}>{children}</a>,
}));

function summary(
  state: "active" | "revoked" = "active",
): Extract<PilotSummaryDto, { state: "active" | "revoked" }> {
  const meter = (
    limit: string,
    used = "2",
    held = "1",
    remaining = "47",
  ): PilotMeterSnapshot => ({
    limit,
    kind: "lifetime",
    totals: {
      state: "verified",
      used,
      held,
      knownUsedLowerBound: used,
      knownHeldLowerBound: held,
    },
    remaining,
    mutationBindingReady: true,
    overLimit: false,
    openingHeaderId: null,
    openingSequence: null,
  });
  return {
    state,
    policyVersion: "mvp-free-pilot-v1",
    policyHash: "a".repeat(64),
    provisioning: {
      supplierPurchase: {
        state: "deferred",
        reason: "supplier_purchasing_deferred",
      },
      existingAccountSetupMeter: "publishing.connections",
    },
    meters: {
      "creative.static": meter("50"),
      "creative.video": meter("10", "1", "0", "9"),
      "intelligence.research": meter("20", "0", "0", "20"),
      "intelligence.competitors": { ...meter("10"), kind: "capacity" },
      "planning.relay": meter("100"),
      "storage.bytes": {
        ...meter("1073741824", "1048576", "1024", "1072692224"),
        kind: "capacity",
      },
      "publishing.connections": { ...meter("5"), kind: "capacity" },
      "publishing.posts": meter("50"),
      "planning.campaigns": { ...meter("10"), kind: "capacity" },
      "advertising.campaigns": { ...meter("10"), kind: "capacity" },
    },
  };
}
function row(name: string) {
  return within(screen.getByRole("row", { name: new RegExp(`^${name}`) }));
}
function deferred() {
  let resolve!: (value: PilotSummaryDto) => void;
  const promise = new Promise<PilotSummaryDto>((done) => {
    resolve = done;
  });
  return { promise, resolve };
}
beforeEach(() => {
  fixture.state = {
    status: "ready",
    actor: { id: "reader-a" },
    selectedWorkspace: { id: "workspace-a", name: "Studio A" },
    generation: 1,
  };
  fixture.request.mockReset().mockResolvedValue(summary());
});
afterEach(cleanup);

describe("Pilot usage read-only UI", () => {
  it("renders persisted used/held/remaining and policy identity for all ten features", async () => {
    render(<PilotUsagePanel />);
    await screen.findByText(
      "This workspace’s free Pilot is active. Pending work holds allowance until its outcome is confirmed.",
    );
    expect(row("Images").getByText("47")).toBeTruthy();
    expect(row("Images").getByText("2")).toBeTruthy();
    expect(row("Images").getByText("1")).toBeTruthy();
    expect(row("Shared storage").getByText("1 GiB")).toBeTruthy();
    expect(screen.getAllByRole("row")).toHaveLength(11);
    expect(screen.getByRole("table").getAttribute("data-policy-hash")).toBe(
      "a".repeat(64),
    );
    expect(fixture.request).toHaveBeenCalledWith(
      "/api/billing/workspaces/:workspaceId/pilot",
      expect.objectContaining({ signal: expect.any(AbortSignal) }),
    );
  });
  it("distinguishes exact exhaustion, unknown totals and an unavailable action", async () => {
    const value = summary();
    value.meters["creative.static"] = {
      ...value.meters["creative.static"],
      remaining: "0",
    };
    value.meters["creative.video"] = {
      ...value.meters["creative.video"],
      mutationBindingReady: false,
    };
    value.meters["planning.relay"] = {
      ...value.meters["planning.relay"],
      totals: {
        state: "unavailable",
        used: null,
        held: null,
        knownUsedLowerBound: "0",
        knownHeldLowerBound: "0",
        reason: "missing_source_binding",
      },
      remaining: null,
    };
    fixture.request.mockResolvedValue(value);
    render(<PilotUsagePanel />);
    await screen.findByText("Limit reached");
    expect(row("Videos").getByText("Unavailable")).toBeTruthy();
    expect(row("Videos").queryByText("9")).toBeNull();
    expect(row("Guido requests").getAllByText("Unknown")).toHaveLength(2);
    expect(row("Guido requests").getByText("Unavailable")).toBeTruthy();
  });
  it("shows revoked historical usage without advertising remaining access", async () => {
    fixture.request.mockResolvedValue(summary("revoked"));
    render(<PilotUsagePanel />);
    await screen.findByText(/Pilot access was revoked/);
    expect(row("Images").getByText("2")).toBeTruthy();
    expect(row("Images").getByText("Unavailable")).toBeTruthy();
    expect(row("Images").queryByText("47")).toBeNull();
  });
  it("discards delayed old-workspace results and clears the table immediately on a switch", async () => {
    const old = deferred();
    const next = deferred();
    fixture.request
      .mockReturnValueOnce(old.promise)
      .mockReturnValueOnce(next.promise);
    const view = render(<PilotUsagePanel />);
    fixture.state.selectedWorkspace = { id: "workspace-b", name: "Studio B" };
    fixture.state.generation++;
    view.rerender(<PilotUsagePanel />);
    await act(async () => old.resolve(summary()));
    expect(screen.queryByRole("table")).toBeNull();
    expect(screen.getByRole("status").textContent).toContain("Checking");
    await act(async () => next.resolve(summary("revoked")));
    expect(screen.getByRole("table").textContent).toContain("Studio B");
    expect(screen.queryByText(/free Pilot is active/)).toBeNull();
  });
  it("clears prior values during refresh and on a failed refresh, then allows retry", async () => {
    render(<PilotUsagePanel />);
    await screen.findByRole("table");
    fixture.request.mockRejectedValueOnce(Error("offline"));
    fireEvent.click(
      screen.getByRole("button", { name: "Refresh Pilot usage" }),
    );
    expect(screen.queryByRole("table")).toBeNull();
    await screen.findByRole("alert");
    expect(screen.queryByText("47")).toBeNull();
    fireEvent.click(
      screen.getByRole("button", { name: "Refresh Pilot usage" }),
    );
    await screen.findByRole("table");
  });
  it("treats missing grants as unenrolled and never creates a grant from a read", async () => {
    fixture.request.mockResolvedValue({
      ...summary(),
      state: "unconfigured",
      meters: null,
      policyHash: null,
    });
    render(<PilotUsagePanel />);
    await screen.findByText(
      "This workspace is not enrolled in the free Pilot.",
    );
    expect(
      screen
        .getByRole("link", { name: "Review Pilot enrollment in Brand" })
        .getAttribute("href"),
    ).toBe("/brand");
    expect(screen.queryByRole("table")).toBeNull();
    expect(fixture.request).toHaveBeenCalledTimes(1);
    expect(fixture.request.mock.calls[0][1].method).toBeUndefined();
  });
  it("does not fetch while signed out and rejects malformed data instead of claiming enrollment", async () => {
    fixture.state.status = "signed_out";
    const view = render(<PilotAccountStatus />);
    expect(fixture.request).not.toHaveBeenCalled();
    fixture.state.status = "ready";
    fixture.state.generation++;
    fixture.request.mockResolvedValue({ state: "unexpected" });
    view.rerender(<PilotAccountStatus />);
    await screen.findByText("Pilot status unavailable");
    expect(screen.queryByText("Not enrolled in Pilot")).toBeNull();
  });
});
