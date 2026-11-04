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

it("shows the USD balance and blocks below the next-request reserve even with calls left", async () => {
  vi.stubGlobal(
    "fetch",
    vi.fn(async () =>
      Response.json({
        usage: {
          used: 26,
          limit: 250,
          remaining: 224,
          workspaceName: "Library",
          dollars: {
            limitMicrousd: 5_000_000,
            committedMicrousd: 4_990_000,
            remainingMicrousd: 10_000,
            minimumRequestMicrousd: 578985,
          },
        },
      }),
    ),
  );
  render(<RelayUsage busy={false} />);
  expect(
    await screen.findByText("US$0.0100 budget · 224 of 250 AI calls remaining"),
  ).toBeTruthy();
  expect(
    screen.getByText(/Dollar budget too low for another request/),
  ).toBeTruthy();
});

it("shows automatic pricing validation without hiding a pricing refusal", async () => {
  let status = "verified";
  vi.stubGlobal(
    "fetch",
    vi.fn(async () =>
      Response.json({
        usage: {
          used: 28,
          limit: 250,
          remaining: 222,
          workspaceName: "Library",
          dollars: {
            limitMicrousd: 5000000,
            committedMicrousd: 576,
            remainingMicrousd: 4999424,
            minimumRequestMicrousd: 578985,
            pricing: {
              status,
              checkedAt: "2026-11-04T12:00:00Z",
              validUntil: "2026-11-07T12:00:00Z",
              nextCheckAt: "2026-11-05T12:00:00Z",
              automatic: true,
              lastError: null,
            },
          },
        },
      }),
    ),
  );
  const view = render(<RelayUsage busy={false} />);
  expect(
    await screen.findByText(/Pricing verified automatically/),
  ).toBeTruthy();
  view.rerender(<RelayUsage busy />);
  status = "review_required";
  view.rerender(<RelayUsage busy={false} />);
  expect(await screen.findByText(/Pricing has not been verified/)).toBeTruthy();
  expect(
    screen.getByText("US$4.9994 budget · 222 of 250 AI calls remaining"),
  ).toBeTruthy();
});
