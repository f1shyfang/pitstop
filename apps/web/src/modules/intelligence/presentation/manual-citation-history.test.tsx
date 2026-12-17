// @vitest-environment jsdom
import {
  act,
  cleanup,
  fireEvent,
  render,
  screen,
  waitFor,
} from "@testing-library/react";
import { StrictMode } from "react";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import { ApiError } from "@/lib/client/api-fetch";
import {
  type ManualCitation,
  ManualCitationHistory,
} from "./manual-citation-history";

const h = vi.hoisted(() => ({ request: vi.fn() }));
vi.mock("@/lib/client/api-fetch", async (original) => ({
  ...(await original<typeof import("@/lib/client/api-fetch")>()),
  useWorkspaceApi: () => ({ request: h.request }),
}));
const row: ManualCitation = {
  id: "11111111-1111-4111-8111-111111111111",
  kind: "manual_customer",
  origin: "manual",
  sourceClass: "manual_review",
  excerpt: "Retained manual note",
  current_revision: 1,
  version: 1,
};
const older = {
  ...row,
  id: "33333333-3333-4333-8333-333333333333",
  excerpt: "Earlier note",
};
let current: boolean;
const selected = vi.fn();
const unavailable = vi.fn();
const reading = vi.fn();
const props = () => ({
  trends: true,
  disabled: false,
  invalidation: 0,
  current: () => current,
  onReading: reading,
  onSelect: selected,
  onUnavailable: unavailable,
});
function deferred<T>() {
  let resolve!: (value: T) => void;
  let reject!: (cause: unknown) => void;
  const promise = new Promise<T>((yes, no) => {
    resolve = yes;
    reject = no;
  });
  return { promise, resolve, reject };
}
const click = (name: string) =>
  fireEvent.click(screen.getByRole("button", { name }));
beforeEach(() => {
  current = true;
  h.request.mockReset();
  selected.mockReset();
  unavailable.mockReset();
  reading.mockReset();
  h.request.mockImplementation(async (path: string) =>
    path.includes("?") ? { items: [row], nextCursor: null } : row,
  );
});
afterEach(cleanup);
it("reads nothing before deliberate browse and does not select or write on reads", async () => {
  render(<ManualCitationHistory {...props()} />);
  expect(h.request).not.toHaveBeenCalled();
  click("Browse manual customer history");
  await screen.findByText(/Retained manual note/);
  expect(h.request).toHaveBeenLastCalledWith(
    expect.stringMatching(/evidence\?view=manual&limit=25$/),
  );
  click("Review source");
  await screen.findByRole("button", { name: "Select reviewed revision 1" });
  expect(selected).not.toHaveBeenCalled();
  expect(h.request.mock.calls.every((call) => call.length === 1)).toBe(true);
  click("Select reviewed revision 1");
  expect(selected).toHaveBeenCalledWith(row);
});
it("uses signed continuation verbatim and serializes duplicate clicks", async () => {
  const held = deferred<{ items: ManualCitation[]; nextCursor: null }>();
  h.request.mockImplementation((path: string) =>
    path.includes("cursor=")
      ? held.promise
      : Promise.resolve({ items: [row], nextCursor: "signed+cursor/=secret" }),
  );
  render(<ManualCitationHistory {...props()} />);
  click("Browse manual customer history");
  await screen.findByText(/Retained manual note/);
  click("Load older manual citations");
  click("Load older manual citations");
  expect(h.request).toHaveBeenCalledTimes(2);
  expect(h.request).toHaveBeenLastCalledWith(
    expect.stringContaining("cursor=signed%2Bcursor%2F%3Dsecret"),
  );
  await act(async () => held.resolve({ items: [older], nextCursor: null }));
  await screen.findByText(/Earlier note/);
  expect(screen.getAllByRole("button", { name: "Review source" })).toHaveLength(
    2,
  );
});
it("browses manual trend history independently", async () => {
  const trend = {
    ...row,
    kind: "trend_source",
    sourceClass: "manual_observation",
    excerpt: "Manual trend note",
    windowStart: "2026-01-01T00:00:00Z",
    windowEnd: "2026-01-07T00:00:00Z",
    limitations: "Owner interpretation only",
  };
  h.request.mockImplementation(async (path: string) =>
    path.includes("?") ? { items: [trend], nextCursor: null } : trend,
  );
  render(<ManualCitationHistory {...props()} />);
  click("Browse manual trend history");
  await screen.findByText(/Manual trend note/);
  expect(h.request).toHaveBeenLastCalledWith(
    expect.stringMatching(/view=manual-trends&limit=25$/),
  );
  click("Review source");
  await screen.findByRole("button", { name: "Select reviewed revision 1" });
  click("Select reviewed revision 1");
  expect(selected).toHaveBeenCalledWith(trend);
});
it("keeps trend browsing behind existing support", () => {
  render(<ManualCitationHistory {...props()} trends={false} />);
  expect(
    screen.queryByRole("button", { name: "Browse manual trend history" }),
  ).toBeNull();
});
it.each([
  ["wrong id", { ...row, id: older.id }],
  ["older revision", { ...row, current_revision: 0 }],
  ["contradictory same revision", { ...row, excerpt: "Different bytes" }],
  ["provider row", { ...row, origin: "provider" }],
  ["wrong kind", { ...row, kind: "competitor_ad" }],
  ["unsupported classification", { ...row, sourceClass: "invented" }],
])("refuses an unverified exact detail %s", async (_label, value) => {
  h.request.mockImplementation(async (path: string) =>
    path.includes("?") ? { items: [row], nextCursor: null } : value,
  );
  render(<ManualCitationHistory {...props()} />);
  click("Browse manual customer history");
  await screen.findByText(/Retained manual note/);
  click("Review source");
  await screen.findByText(/This source could not be verified/);
  expect(screen.queryByText(/Retained manual note/)).toBeNull();
  expect(screen.queryByRole("button", { name: /Select reviewed/ })).toBeNull();
  expect(selected).not.toHaveBeenCalled();
  expect(reading.mock.calls.map((call) => call[1])).toEqual([true, false]);
});
it.each([401, 403, 404, 410, 503])(
  "does not fall back to list content after exact read failure %s",
  async (status) => {
    h.request.mockImplementation(async (path: string) => {
      if (path.includes("?")) return { items: [row], nextCursor: null };
      throw new ApiError("ERROR", "Private upstream text", status);
    });
    render(<ManualCitationHistory {...props()} />);
    click("Browse manual customer history");
    await screen.findByText(/Retained manual note/);
    click("Review source");
    await screen.findByRole("alert");
    expect(screen.queryByText(/Retained manual note/)).toBeNull();
    expect(screen.queryByText(/Private upstream text/)).toBeNull();
    expect(
      screen.queryByRole("button", { name: /Select reviewed/ }),
    ).toBeNull();
    expect(
      screen.getByRole("button", { name: "Reload citation history" }),
    ).toHaveProperty("disabled", false);
    expect(unavailable).toHaveBeenCalledTimes(status === 503 ? 0 : 1);
  },
);
it("withdraws expired exact content and never offers selection", async () => {
  h.request.mockImplementation(async (path: string) =>
    path.includes("?")
      ? { items: [row], nextCursor: null }
      : { ...row, expired: true, excerpt: "" },
  );
  render(<ManualCitationHistory {...props()} />);
  click("Browse manual customer history");
  await screen.findByText(/Retained manual note/);
  click("Review source");
  await screen.findByText(/This citation expired/);
  expect(screen.queryByText(/Retained manual note/)).toBeNull();
  expect(unavailable).toHaveBeenCalledWith(row.id, "expired");
  expect(selected).not.toHaveBeenCalled();
});
it("rejects malformed and foreign-kind history without exposing rows", async () => {
  h.request.mockResolvedValue({
    items: [{ ...row, origin: "provider" }],
    nextCursor: null,
  });
  render(<ManualCitationHistory {...props()} />);
  click("Browse manual customer history");
  await screen.findByRole("alert");
  expect(screen.queryByText(/Retained manual note/)).toBeNull();
  expect(h.request).toHaveBeenCalledTimes(1);
});
it("retires a held older page when new expiry invalidates history", async () => {
  const held = deferred<{ items: ManualCitation[]; nextCursor: null }>();
  h.request.mockImplementation((path: string) =>
    path.includes("cursor=")
      ? held.promise
      : Promise.resolve({ items: [row], nextCursor: "next" }),
  );
  const view = render(<ManualCitationHistory {...props()} />);
  click("Browse manual customer history");
  await screen.findByText(/Retained manual note/);
  click("Load older manual citations");
  view.rerender(<ManualCitationHistory {...props()} invalidation={1} />);
  await screen.findByText(/Evidence changed/);
  await act(async () => held.resolve({ items: [older], nextCursor: null }));
  expect(screen.queryByText(/Earlier note/)).toBeNull();
  expect(
    screen.queryByRole("button", { name: "Load older manual citations" }),
  ).toBeNull();
  expect(h.request).toHaveBeenCalledTimes(2);
});
it("ignores held detail after a scope replacement and prevents further reads", async () => {
  const held = deferred<ManualCitation>();
  h.request.mockImplementation((path: string) =>
    path.includes("?")
      ? Promise.resolve({ items: [row], nextCursor: null })
      : held.promise,
  );
  render(<ManualCitationHistory {...props()} />);
  click("Browse manual customer history");
  await screen.findByText(/Retained manual note/);
  click("Review source");
  current = false;
  await act(async () =>
    held.resolve({
      ...row,
      current_revision: 2,
      version: 2,
      excerpt: "Foreign late detail",
    }),
  );
  expect(screen.queryByText("Foreign late detail")).toBeNull();
  expect(selected).not.toHaveBeenCalled();
  expect(h.request).toHaveBeenCalledTimes(2);
});
it("blocks revoked selection even before the invalidation effect settles", async () => {
  const view = render(<ManualCitationHistory {...props()} />);
  click("Browse manual customer history");
  await screen.findByText(/Retained manual note/);
  click("Review source");
  await screen.findByRole("button", { name: "Select reviewed revision 1" });
  view.rerender(<ManualCitationHistory {...props()} invalidation={1} />);
  expect(
    screen.queryByRole("button", { name: "Select reviewed revision 1" }),
  ).toBeNull();
  expect(selected).not.toHaveBeenCalled();
});
it("restarts correctly under StrictMode and permits deliberate reload after failure", async () => {
  h.request
    .mockRejectedValueOnce(Error("offline"))
    .mockResolvedValue({ items: [row], nextCursor: null });
  render(
    <StrictMode>
      <ManualCitationHistory {...props()} />
    </StrictMode>,
  );
  click("Browse manual customer history");
  await screen.findByRole("alert");
  click("Reload citation history");
  await screen.findByText(/Retained manual note/);
  expect(h.request).toHaveBeenCalledTimes(2);
});
it("rejects nonadvancing cursors and retains explicit bounded reload", async () => {
  h.request.mockResolvedValue({ items: [row], nextCursor: "same" });
  render(<ManualCitationHistory {...props()} />);
  click("Browse manual customer history");
  await screen.findByText(/Retained manual note/);
  click("Load older manual citations");
  await screen.findByRole("alert");
  expect(h.request).toHaveBeenCalledTimes(2);
  expect(selected).not.toHaveBeenCalled();
});
it("does not display a stale detail after a failed subsequent read", async () => {
  h.request.mockImplementation(async (path: string) =>
    path.includes("?") ? { items: [row], nextCursor: null } : row,
  );
  render(<ManualCitationHistory {...props()} />);
  click("Browse manual customer history");
  await screen.findByText(/Retained manual note/);
  click("Review source");
  await screen.findByRole("button", { name: "Select reviewed revision 1" });
  h.request.mockRejectedValueOnce(new ApiError("ERROR", "Unavailable", 503));
  click("Review source");
  await screen.findByRole("alert");
  expect(
    screen.queryByRole("button", { name: "Select reviewed revision 1" }),
  ).toBeNull();
  expect(selected).not.toHaveBeenCalled();
  await waitFor(() => expect(reading).toHaveBeenCalledTimes(4));
});
it("reaches older healthy citations after a deliberate reload of a due page", async () => {
  h.request.mockImplementation(async (path: string) =>
    path.includes("cursor=")
      ? { items: [older], nextCursor: null }
      : {
          items: [{ ...row, expired: true, excerpt: "" }],
          nextCursor: "older",
        },
  );
  render(<ManualCitationHistory {...props()} />);
  click("Browse manual customer history");
  await screen.findByRole("alert");
  expect(unavailable).toHaveBeenCalledWith(row.id, "expired");
  click("Reload citation history");
  await screen.findByRole("button", { name: "Load older manual citations" });
  expect(screen.queryByText(/Retained manual note/)).toBeNull();
  click("Load older manual citations");
  await screen.findByText(/Earlier note/);
  expect(unavailable).toHaveBeenCalledTimes(1);
});
it("never revives a positively removed row in a stale history response", async () => {
  h.request.mockImplementation(async (path: string) => {
    if (path.includes("?")) return { items: [row], nextCursor: null };
    throw new ApiError("NOT_FOUND", "Missing", 404);
  });
  render(<ManualCitationHistory {...props()} />);
  click("Browse manual customer history");
  await screen.findByText(/Retained manual note/);
  click("Review source");
  await screen.findByRole("alert");
  click("Reload citation history");
  await waitFor(() => expect(h.request).toHaveBeenCalledTimes(3));
  expect(screen.queryByText(/Retained manual note/)).toBeNull();
  expect(screen.queryByRole("button", { name: "Review source" })).toBeNull();
});
it("honors an expired exact response even if its revision predates discovery", async () => {
  h.request.mockImplementation(async (path: string) =>
    path.includes("?")
      ? {
          items: [{ ...row, current_revision: 2, version: 2 }],
          nextCursor: null,
        }
      : { ...row, expired: true, excerpt: "" },
  );
  render(<ManualCitationHistory {...props()} />);
  click("Browse manual customer history");
  await screen.findByText(/Retained manual note/);
  click("Review source");
  await screen.findByText(/This citation expired/);
  expect(unavailable).toHaveBeenCalledWith(row.id, "expired");
  expect(screen.queryByText(/Retained manual note/)).toBeNull();
});
it("honors parent redaction knowledge even after a picker remount", async () => {
  render(
    <ManualCitationHistory
      {...props()}
      isUnavailable={(id) => id === row.id}
    />,
  );
  click("Browse manual customer history");
  await screen.findByText(/No manual citations/);
  expect(screen.queryByText(/Retained manual note/)).toBeNull();
  expect(screen.queryByRole("button", { name: "Review source" })).toBeNull();
});
it("keeps unsupported legacy manual rows read-only without trapping older pages", async () => {
  h.request.mockImplementation(async (path: string) =>
    path.includes("cursor=")
      ? { items: [older], nextCursor: null }
      : { items: [{ ...row, sourceClass: null }], nextCursor: "next" },
  );
  render(<ManualCitationHistory {...props()} />);
  click("Browse manual customer history");
  await screen.findByText(/no supported citation classification/);
  expect(screen.getByRole("button", { name: "Review source" })).toHaveProperty(
    "disabled",
    true,
  );
  click("Load older manual citations");
  await screen.findByText(/Earlier note/);
  expect(
    screen.getAllByRole("button", { name: "Review source" })[1],
  ).toHaveProperty("disabled", false);
  expect(h.request).toHaveBeenCalledTimes(2);
});
it("refuses an exact detail older than a positively known current head", async () => {
  render(<ManualCitationHistory {...props()} minimumRevision={() => 2} />);
  click("Browse manual customer history");
  await screen.findByText(/Retained manual note/);
  click("Review source");
  await screen.findByText(/This source could not be verified/);
  expect(screen.queryByRole("button", { name: /Select reviewed/ })).toBeNull();
  expect(selected).not.toHaveBeenCalled();
});
