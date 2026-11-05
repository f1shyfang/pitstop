// @vitest-environment jsdom
import { act, cleanup, render, screen, waitFor } from "@testing-library/react";
import { afterEach, expect, it, vi } from "vitest";
import { RelayUsage } from "./relay-usage";

const identity = vi.hoisted(() => ({ user: { id: "owner" } }));
vi.mock("@clerk/nextjs", () => ({ useUser: () => identity }));
afterEach(() => {
  cleanup();
  vi.unstubAllGlobals();
  vi.useRealTimers();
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
    expect(screen.getByText(/Guido usage unavailable/)).toBeTruthy(),
  );
  expect(screen.getByText("0 of 250 AI calls remaining")).toBeTruthy();
  expect(screen.getByText(/Showing the last known status/)).toBeTruthy();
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
    await screen.findByText("US$0.01 budget · 224 of 250 AI calls remaining"),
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
  expect(
    await screen.findByText(/Pricing changed and needs review/),
  ).toBeTruthy();
  expect(
    screen.getByText("US$5.00 budget · 222 of 250 AI calls remaining"),
  ).toBeTruthy();
});

const pricingUsage = (status: string, lastError: string | null) => ({
  usage: {
    used: 40,
    limit: 250,
    remaining: 210,
    workspaceName: "X post library",
    dollars: {
      limitMicrousd: 5_000_000,
      committedMicrousd: 2_558,
      remainingMicrousd: 4_997_442,
      minimumRequestMicrousd: 578_985,
      pricing: {
        status,
        lastError,
        checkedAt: "2026-11-04T12:00:00Z",
        validUntil: "2026-11-07T12:00:00Z",
        nextCheckAt: "2026-11-05T12:00:00Z",
        automatic: true,
      },
    },
  },
});

it("exposes a failed refresh outside collapsed details while a previous approval remains valid", async () => {
  vi.stubGlobal(
    "fetch",
    vi.fn(async () =>
      Response.json(pricingUsage("verified", "pricing_fetch_failed")),
    ),
  );
  render(<RelayUsage busy={false} />);
  const warning = await screen.findByRole("status", {
    name: "Pricing warning",
  });
  expect(warning.textContent).toContain("Automatic pricing refresh failed.");
  expect(warning.textContent).toContain("previous approval is still valid");
  expect(warning.textContent).toContain("Guido retries automatically");
  expect(warning.closest("details")).toBeNull();
  expect(screen.queryByText(/Pricing verified automatically/)).toBeNull();
  expect(
    screen.getByText("US$5.00 budget · 210 of 250 AI calls remaining"),
  ).toBeTruthy();
  expect(
    screen.getByText(/US\$5.00 of US\$5.00 remains/).textContent,
  ).toContain("US$0.58");
});

it("keeps a failed-refresh warning through a usage outage, then recovers automatically without paid requests", async () => {
  vi.useFakeTimers();
  let response = Response.json(
    pricingUsage("unverified", "pricing_fetch_failed"),
  );
  const fetcher = vi.fn(async (_url: string, _init?: RequestInit) =>
    response.clone(),
  );
  vi.stubGlobal("fetch", fetcher);
  await act(async () => {
    render(<RelayUsage busy={false} />);
  });
  expect(
    screen.getByRole("status", { name: "Pricing warning" }).textContent,
  ).toContain("Paid requests are paused");
  response = new Response(null, { status: 503 });
  await act(async () => {
    await vi.advanceTimersByTimeAsync(60000);
  });
  expect(screen.getByRole("status", { name: "Pricing warning" })).toBeTruthy();
  expect(screen.getByText(/Showing the last known status/)).toBeTruthy();
  response = Response.json(pricingUsage("verified", null));
  await act(async () => {
    await vi.advanceTimersByTimeAsync(60000);
  });
  expect(screen.queryByRole("status", { name: "Pricing warning" })).toBeNull();
  expect(screen.queryByText(/Guido usage unavailable/)).toBeNull();
  expect(screen.getByText(/Pricing verified automatically/)).toBeTruthy();
  expect(fetcher).toHaveBeenCalledTimes(3);
  expect(fetcher.mock.calls.every(([url]) => url === "/api/chat/usage")).toBe(
    true,
  );
  expect(
    screen.getByText("US$5.00 budget · 210 of 250 AI calls remaining"),
  ).toBeTruthy();
});
