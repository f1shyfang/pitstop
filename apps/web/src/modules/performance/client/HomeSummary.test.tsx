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
import { ApiError } from "@/lib/client/api-fetch";
import { defaultRange } from "./api";
import { HomeSummary } from "./HomeSummary";

const stub = vi.hoisted(() => ({
  id: "first",
  request: vi.fn(),
  refresh: vi.fn(),
}));
vi.mock("@/components/providers/workspace-provider", () => {
  function current() {
    return {
      status: "ready",
      actor: { id: "owner" },
      selectedWorkspace: { id: stub.id, role: "owner" },
      generation: 1,
      refresh: stub.refresh,
      current,
    };
  }
  return { useWorkspace: current };
});
function report(days = 7) {
  return {
    range: defaultRange(days),
    sources: [{ provider: "youtube", state: "active" }],
    totals: [
      { metric: "views", value: "0" },
      {
        metric: "likes",
        value: null,
        reason: "partial_coverage",
        knownSubtotal: "24",
      },
      { metric: "spend", value: null, reason: "currency_bucketed" },
    ],
    currencyTotals: [
      {
        currency: "USD",
        amountMinor: "1205",
        coverage: "complete",
        definitionVersion: "v1",
      },
      {
        currency: "JPY",
        amountMinor: null,
        knownSubtotalMinor: "458",
        coverage: "partial",
        definitionVersion: "v2",
      },
    ],
    coverage: [{ metric: "views", state: "complete" }],
    freshness: "stale",
    completeness: "partial",
  };
}
beforeEach(() => {
  stub.id = "first";
  stub.request.mockReset();
  stub.refresh.mockReset();
  vi.stubGlobal("fetch", async (path: string, options: RequestInit) => {
    try {
      return Response.json({ data: await stub.request(path, options) });
    } catch (error) {
      if (error instanceof ApiError)
        return Response.json(
          { error: { code: error.code, message: error.message } },
          { status: error.status },
        );
      throw error;
    }
  });
  vi.useFakeTimers({ toFake: ["Date"] });
  vi.setSystemTime(new Date("2026-11-01T05:30:00Z"));
});
afterEach(() => {
  cleanup();
  vi.unstubAllGlobals();
  vi.useRealTimers();
});
it("distinguishes a measured zero from missing values and keeps spend by currency and definition", async () => {
  stub.request.mockResolvedValue(report());
  render(<HomeSummary />);
  expect(await screen.findByText("0")).toBeTruthy();
  expect(screen.getByText(/known subtotal.*24/i)).toBeTruthy();
  expect(screen.getByText(/USD.*v1/)).toBeTruthy();
  expect(screen.getByText(/12[.,]05/)).toBeTruthy();
  expect(screen.getByText(/JPY.*v2/)).toBeTruthy();
  expect(screen.getByText(/known subtotal.*458/i)).toBeTruthy();
  expect(screen.getByText(/stale/i)).toBeTruthy();
  expect(screen.queryByText("currency_bucketed")).toBeNull();
});
it("rejects an incorrect interval, refreshes after a network error and requests the exact selected range and platform", async () => {
  stub.request
    .mockResolvedValueOnce(report(28))
    .mockRejectedValueOnce(new Error("raw provider secret"))
    .mockResolvedValue(report());
  render(<HomeSummary />);
  await screen.findByText(/could not load/i);
  expect(screen.queryByText("0")).toBeNull();
  fireEvent.click(screen.getByRole("button", { name: "Retry" }));
  await waitFor(() => expect(stub.request).toHaveBeenCalledTimes(2));
  expect(screen.queryByText(/raw provider/)).toBeNull();
  fireEvent.click(await screen.findByRole("button", { name: "Retry" }));
  await screen.findByText("0");
  stub.request.mockResolvedValue(report(28));
  fireEvent.change(screen.getByLabelText("Range"), { target: { value: "28" } });
  fireEvent.change(screen.getByLabelText("Platform"), {
    target: { value: "youtube" },
  });
  await screen.findByText("0");
  const params = new URL(
    stub.request.mock.calls.at(-1)?.[0],
    "https://test.invalid",
  ).searchParams;
  expect(Object.fromEntries(params)).toEqual({
    from: "2026-10-05T00:00:00.000Z",
    to: "2026-11-02T00:00:00.000Z",
    platform: "youtube",
  });
});
it("drops an interrupted read and clears totals on a workspace switch even with a reused generation", async () => {
  const pending = Promise.withResolvers<ReturnType<typeof report>>();
  stub.request
    .mockResolvedValueOnce(report())
    .mockReturnValueOnce(pending.promise)
    .mockRejectedValueOnce(new ApiError("FORBIDDEN", "private", 403));
  const view = render(<HomeSummary />);
  await screen.findByText("0");
  fireEvent.click(screen.getByRole("button", { name: "Refresh" }));
  const signal = stub.request.mock.calls[1][1].signal;
  stub.id = "second";
  view.rerender(<HomeSummary />);
  expect(signal.aborted).toBe(true);
  await act(async () => pending.resolve(report()));
  await screen.findByText(/access/i);
  expect(screen.queryByText("0")).toBeNull();
  expect(screen.queryByText("private")).toBeNull();
});
it("distinguishes an absent source from a plan restriction", async () => {
  stub.request
    .mockRejectedValueOnce(new ApiError("FORBIDDEN", "private", 402))
    .mockResolvedValueOnce({
      ...report(),
      sources: [],
      currencyTotals: undefined,
      totals: [{ metric: "views", value: null, reason: "no_source" }],
    });
  render(<HomeSummary />);
  await screen.findByText(/plan/i);
  fireEvent.click(screen.getByRole("button", { name: "Retry" }));
  await screen.findByText(/no active source/i);
  expect(screen.queryByText("0")).toBeNull();
});

it.each([403, 404])(
  "rechecks denied summary access without remounting the same workspace on %i",
  async (status) => {
    stub.request.mockRejectedValue(
      new ApiError("FORBIDDEN", "private", status),
    );
    render(<HomeSummary />);
    await screen.findByText(/access/i);
    expect(stub.refresh).toHaveBeenCalledExactlyOnceWith("resource-denied");
    expect(stub.request).toHaveBeenCalledTimes(1);
  },
);
it("does not reuse old totals while a previously selected range reloads", async () => {
  const pending = Promise.withResolvers<ReturnType<typeof report>>();
  stub.request.mockResolvedValueOnce(report()).mockReturnValue(pending.promise);
  render(<HomeSummary />);
  await screen.findByText("0");
  fireEvent.change(screen.getByLabelText("Range"), { target: { value: "28" } });
  fireEvent.change(screen.getByLabelText("Range"), { target: { value: "7" } });
  expect(screen.queryByText("0")).toBeNull();
  await act(async () => pending.resolve(report()));
  expect(await screen.findByText("0")).toBeTruthy();
});
