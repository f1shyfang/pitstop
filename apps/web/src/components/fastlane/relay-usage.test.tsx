// @vitest-environment jsdom
import { cleanup, render, screen, waitFor } from "@testing-library/react";
import { afterEach, expect, it, vi } from "vitest";
import { RelayUsage } from "./relay-usage";

const identity = vi.hoisted(() => ({ user: { id: "owner" } }));
vi.mock("@clerk/nextjs", () => ({ useUser: () => identity }));
afterEach(() => {
  cleanup();
  vi.unstubAllGlobals();
  identity.user.id = "owner";
});

it("refreshes remaining usage after a response without model calls and clears stale account data", async () => {
  let remaining = 226;
  const fetcher = vi.fn(async () =>
    Response.json({
      usage: {
        remaining,
        limit: 250,
        used: 250 - remaining,
        workspaceName: "Library",
      },
    }),
  );
  vi.stubGlobal("fetch", fetcher);
  const view = render(<RelayUsage busy={false} />);
  expect(await screen.findByText("226 of 250 AI calls remaining")).toBeTruthy();
  view.rerender(<RelayUsage busy />);
  expect(screen.getByText("Updating usage…")).toBeTruthy();
  remaining = 224;
  view.rerender(<RelayUsage busy={false} />);
  expect(await screen.findByText("224 of 250 AI calls remaining")).toBeTruthy();
  expect(fetcher).toHaveBeenLastCalledWith(
    "/api/chat/usage",
    expect.objectContaining({ cache: "no-store" }),
  );
  identity.user.id = "another";
  view.rerender(<RelayUsage busy />);
  expect(screen.queryByText("224 of 250 AI calls remaining")).toBeNull();
});

it("shows exhausted allowance and an honest read failure", async () => {
  const fetcher = vi
    .fn()
    .mockResolvedValueOnce(
      Response.json({
        usage: {
          remaining: 0,
          used: 250,
          limit: 250,
          workspaceName: "Library",
        },
      }),
    )
    .mockResolvedValueOnce(new Response(null, { status: 503 }));
  vi.stubGlobal("fetch", fetcher);
  const view = render(<RelayUsage busy={false} />);
  expect(await screen.findByText(/AI allowance exhausted/)).toBeTruthy();
  view.rerender(<RelayUsage busy />);
  view.rerender(<RelayUsage busy={false} />);
  await waitFor(() =>
    expect(screen.getByText(/Relay usage unavailable/)).toBeTruthy(),
  );
  expect(screen.queryByText("0 of 250 AI calls remaining")).toBeNull();
});
