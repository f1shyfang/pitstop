// @vitest-environment jsdom
import {
  act,
  cleanup,
  fireEvent,
  render,
  screen,
  within,
} from "@testing-library/react";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import { ApiError } from "@/lib/client/api-fetch";
import { ManualEvidenceClient } from "./manual-evidence";

type Workspace = {
  status: string;
  actor: { id: string };
  selectedWorkspace: { id: string; role: string };
  generation: number;
  current: () => Workspace;
};
const h = vi.hoisted(() => ({
  request: vi.fn(),
  transport: vi.fn(),
  privacy: true,
  manualTrends: false,
  capabilityError: false,
  workspace: {} as Workspace,
}));
vi.mock("@/lib/client/api-fetch", async (original) => ({
  ...(await original<typeof import("@/lib/client/api-fetch")>()),
  useWorkspaceApi: () => ({ request: h.request }),
}));
vi.mock("@/components/providers/workspace-provider", () => ({
  useWorkspace: () => h.workspace,
}));
const row = {
  id: "11111111-1111-4111-8111-111111111111",
  kind: "manual_customer",
  origin: "manual",
  sourceClass: "manual_observation",
  excerpt: "Private observation",
  reference_url: "https://example.test/source",
  observed_at: null,
  captured_at: "2026-12-13T00:00:00Z",
  current_revision: 1,
  version: 1,
  provider: null,
  provider_version: null,
};
beforeEach(() => {
  h.request.mockReset();
  h.transport.mockReset();
  h.privacy = true;
  h.manualTrends = false;
  h.capabilityError = false;
  h.request.mockImplementation((path, init) => {
    if (path.endsWith("/capabilities")) {
      if (h.capabilityError)
        return Promise.reject(Error("Capability read unavailable"));
      return Promise.resolve({
        research: { privacy: h.privacy, manualTrends: h.manualTrends },
      });
    }
    return Promise.resolve(h.transport(path, init)).then((value) =>
      path.includes("?view=manual") && Array.isArray(value)
        ? {
            items: value.filter(
              (item) =>
                item.kind ===
                  (path.includes("view=manual-trends")
                    ? "trend_source"
                    : "manual_customer") && item.origin === "manual",
            ),
            nextCursor: null,
          }
        : value,
    );
  });
  h.workspace = {
    status: "ready",
    actor: { id: "a" },
    selectedWorkspace: { id: "w", role: "owner" },
    generation: 1,
    current: () => h.workspace,
  };
  h.transport.mockResolvedValue([]);
});
afterEach(cleanup);
const click = (name: string) =>
  fireEvent.click(screen.getByRole("button", { name }));
it("reads recent manual records without claiming provider verification and keeps member access read-only", async () => {
  h.workspace.selectedWorkspace.role = "member";
  h.transport.mockResolvedValue([
    row,
    { ...row, id: "provider", origin: "provider", excerpt: "Provider only" },
  ]);
  render(<ManualEvidenceClient />);
  await screen.findByText("Private observation");
  expect(screen.queryByText("Provider only")).toBeNull();
  expect(
    screen.queryByRole("button", { name: "Add manual evidence" }),
  ).toBeNull();
  expect(screen.getByText(/Manual evidence history/)).toBeTruthy();
  expect(screen.getByText(/Unverified/)).toBeTruthy();
});
it("retries the identical create command and key after an uncertain transport failure", async () => {
  h.transport.mockImplementation(async (_path, init) => {
    if (init?.method === "POST") {
      if (
        h.request.mock.calls.filter(([, i]) => i?.method === "POST").length ===
        1
      )
        throw Error("Connection lost");
      return { id: row.id };
    }
    return [];
  });
  render(<ManualEvidenceClient />);
  await screen.findByText("No recent manual evidence.");
  click("Add manual evidence");
  fireEvent.change(screen.getByLabelText("Evidence excerpt"), {
    target: { value: "New private text" },
  });
  click("Save evidence");
  await screen.findByText("Connection lost");
  click("Retry exact command");
  await screen.findByText("Evidence saved.");
  const writes = h.request.mock.calls.filter(([, i]) => i?.method === "POST");
  expect(writes).toHaveLength(2);
  expect(writes[1]).toEqual(writes[0]);
  expect(JSON.parse(writes[0][1].body)).toEqual({
    excerpt: "New private text",
    referenceUrl: null,
    observedAt: null,
  });
});
it("loads the current head before correcting and submits its exact version", async () => {
  h.transport.mockImplementation(async (path, init) =>
    init?.method === "PATCH"
      ? { id: row.id }
      : path.endsWith(row.id)
        ? {
            ...row,
            version: 4,
            current_revision: 3,
            excerpt: "Current private text",
          }
        : [row],
  );
  render(<ManualEvidenceClient />);
  await screen.findByText("Private observation");
  click("Correct evidence");
  await screen.findByDisplayValue("Current private text");
  fireEvent.change(screen.getByLabelText("Evidence excerpt"), {
    target: { value: "Corrected text" },
  });
  click("Save evidence");
  await screen.findByText("Evidence saved.");
  const write = h.request.mock.calls.find(([, i]) => i?.method === "PATCH");
  expect(JSON.parse(write?.[1].body ?? "null")).toMatchObject({
    excerpt: "Corrected text",
    expectedVersion: 4,
  });
});
it("requires redaction confirmation and reports local completion separately from downstream delivery", async () => {
  h.transport.mockImplementation(async (path, init) =>
    init?.method === "DELETE"
      ? {
          id: row.id,
          redacted: true,
          localComplete: true,
          pendingDestinations: ["planning"],
        }
      : path.endsWith(row.id)
        ? row
        : [row],
  );
  render(<ManualEvidenceClient />);
  await screen.findByText("Private observation");
  click("Redact evidence");
  await screen.findByText(/Redact this evidence/);
  expect(h.request.mock.calls.some(([, i]) => i?.method === "DELETE")).toBe(
    false,
  );
  click("Confirm redaction");
  await screen.findByText(/Removed locally. Downstream updates are pending/);
  const write = h.request.mock.calls.find(([, i]) => i?.method === "DELETE");
  expect(JSON.parse(write?.[1].body ?? "null")).toEqual({ expectedVersion: 1 });
});
it("clears private content and ignores held reads when workspace changes", async () => {
  let resolve!: (v: unknown) => void;
  h.transport
    .mockResolvedValueOnce([row])
    .mockImplementationOnce(
      () =>
        new Promise((r) => {
          resolve = r;
        }),
    )
    .mockResolvedValue([]);
  const view = render(<ManualEvidenceClient />);
  await screen.findByText("Private observation");
  click("Correct evidence");
  h.workspace = {
    ...h.workspace,
    selectedWorkspace: { id: "other", role: "owner" },
    generation: 2,
  };
  view.rerender(<ManualEvidenceClient />);
  expect(screen.queryByText("Private observation")).toBeNull();
  await act(async () => resolve(row));
  expect(screen.queryByDisplayValue("Private observation")).toBeNull();
});

it("keeps unavailable writes unavailable and prevents changing an unresolved command", async () => {
  h.transport.mockImplementation(async (_path, init) => {
    if (init?.method === "POST")
      throw new ApiError(
        "PROVIDER_UNAVAILABLE",
        "Intelligence is temporarily unavailable.",
        503,
      );
    return [];
  });
  render(<ManualEvidenceClient />);
  await screen.findByText("No recent manual evidence.");
  click("Add manual evidence");
  fireEvent.change(screen.getByLabelText("Evidence excerpt"), {
    target: { value: "Synthetic prerequisite test" },
  });
  click("Save evidence");
  await screen.findByText("Intelligence is temporarily unavailable.");
  expect(screen.queryByText("Evidence saved.")).toBeNull();
  expect(
    (screen.getByLabelText("Evidence excerpt") as HTMLTextAreaElement).disabled,
  ).toBe(true);
  expect(
    (
      screen.getByRole("button", {
        name: "Close evidence editor",
      }) as HTMLButtonElement
    ).disabled,
  ).toBe(true);
});
it("requires a fresh head after correction CAS conflict rather than silently rebasing", async () => {
  h.transport.mockImplementation(async (path, init) => {
    if (init?.method === "PATCH")
      throw new ApiError(
        "CONFLICT",
        "The record changed. Refresh and try again.",
        409,
      );
    return path.endsWith(row.id) ? row : [row];
  });
  render(<ManualEvidenceClient />);
  await screen.findByText("Private observation");
  click("Correct evidence");
  await screen.findByDisplayValue("Private observation");
  click("Save evidence");
  await screen.findByText("The record changed. Refresh and try again.");
  expect(
    (screen.getByRole("button", { name: "Save evidence" }) as HTMLButtonElement)
      .disabled,
  ).toBe(true);
  expect(
    screen.queryByRole("button", { name: "Retry exact command" }),
  ).toBeNull();
  click("Close evidence editor");
  click("Correct evidence");
  await screen.findByDisplayValue("Private observation");
  expect(
    h.request.mock.calls.filter(
      ([path, init]) => path.endsWith(row.id) && !init?.method,
    ),
  ).toHaveLength(2);
});
it("does not replace an unavailable read with an empty success state", async () => {
  h.transport.mockRejectedValue(
    new ApiError("PROVIDER_UNAVAILABLE", "Read unavailable", 503),
  );
  render(<ManualEvidenceClient />);
  await screen.findByRole("alert");
  expect(screen.queryByText("No recent manual evidence.")).toBeNull();
});
it("clears an unsaved private draft when actor changes within the same workspace", async () => {
  const view = render(<ManualEvidenceClient />);
  await screen.findByText("No recent manual evidence.");
  click("Add manual evidence");
  fireEvent.change(screen.getByLabelText("Evidence excerpt"), {
    target: { value: "Prior actor private draft" },
  });
  h.workspace = { ...h.workspace, actor: { id: "other" } };
  view.rerender(<ManualEvidenceClient />);
  expect(screen.queryByDisplayValue("Prior actor private draft")).toBeNull();
});

it("keeps authoring unavailable when privacy readiness is false while preserving owner redaction", async () => {
  h.privacy = false;
  h.transport.mockImplementation(async (path, init) =>
    init?.method === "DELETE"
      ? { redacted: true, localComplete: true, pendingDestinations: [] }
      : path.endsWith(row.id)
        ? row
        : [row],
  );
  render(<ManualEvidenceClient />);
  await screen.findByText("Private observation");
  expect(
    screen.queryByRole("button", { name: "Add manual evidence" }),
  ).toBeNull();
  expect(screen.queryByRole("button", { name: "Correct evidence" })).toBeNull();
  expect(
    screen.getByText(/Private evidence authoring is currently unavailable/),
  ).toBeTruthy();
  click("Redact evidence");
  await screen.findByText(/Redact this evidence/);
  click("Confirm redaction");
  await screen.findByText(
    "Removed locally. No downstream updates are pending.",
  );
  expect(
    h.request.mock.calls.some(
      ([, init]) => init?.method === "POST" || init?.method === "PATCH",
    ),
  ).toBe(false);
});
it("keeps readable evidence and denies authoring when capability reads fail", async () => {
  h.capabilityError = true;
  h.transport.mockResolvedValue([row]);
  render(<ManualEvidenceClient />);
  await screen.findByText("Private observation");
  expect(
    screen.queryByRole("button", { name: "Add manual evidence" }),
  ).toBeNull();
  expect(screen.queryByRole("button", { name: "Correct evidence" })).toBeNull();
  expect(screen.getByRole("button", { name: "Redact evidence" })).toBeTruthy();
});
it("holds dependent insight views closed through uncertain writes until the exact retry resolves", async () => {
  const changed = vi.fn();
  const pending = vi.fn();
  let writes = 0;
  h.transport.mockImplementation(async (_path, init) => {
    if (init?.method === "POST") {
      if (++writes === 1) throw Error("Uncertain evidence save");
      return { id: row.id };
    }
    return [];
  });
  render(
    <ManualEvidenceClient onChanged={changed} onPendingChange={pending} />,
  );
  await screen.findByText("No recent manual evidence.");
  click("Add manual evidence");
  fireEvent.change(screen.getByLabelText("Evidence excerpt"), {
    target: { value: "Private text" },
  });
  click("Save evidence");
  await screen.findByText("Uncertain evidence save");
  expect(pending.mock.calls).toEqual([[true]]);
  expect(changed).not.toHaveBeenCalled();
  click("Retry exact command");
  await screen.findByText("Evidence saved.");
  expect(pending.mock.calls).toEqual([[true], [true], [false]]);
  expect(changed).toHaveBeenCalledTimes(1);
});

it("removes the stale excerpt and editor after a scrubbed replay", async () => {
  let writes = 0;
  const changed = vi.fn();
  h.transport.mockImplementation(async (path, init) => {
    if (init?.method) {
      if (++writes === 1) throw Error("Outcome unknown");
      throw new ApiError("CONFLICT", "Receipt erased", 409, {
        receipt: "redacted",
      });
    }
    if (path.endsWith(row.id)) return row;
    return writes === 2 ? [] : [row];
  });
  render(<ManualEvidenceClient onChanged={changed} />);
  await screen.findByText("Private observation");
  click("Add manual evidence");
  fireEvent.change(screen.getByLabelText("Evidence excerpt"), {
    target: { value: "Private retry" },
  });
  click("Save evidence");
  await screen.findByText("Outcome unknown");
  click("Retry exact command");
  await screen.findByText(/redacted/i);
  expect(screen.queryByDisplayValue("Private retry")).toBeNull();
  expect(screen.queryByText("Private observation")).toBeNull();
  expect(
    screen.queryByRole("button", { name: "Retry exact command" }),
  ).toBeNull();
  expect(changed).toHaveBeenCalledTimes(1);
});

it("can refresh failed capabilities while preserving the paused command after invalidation", async () => {
  const changed = vi.fn();
  const pending = vi.fn();
  let writes = 0;
  h.transport.mockImplementation(async (_path, init) => {
    if (init?.method !== "POST") return [];
    if (++writes === 1) throw Error("Evidence result unknown");
    return { id: row.id };
  });
  const view = render(
    <ManualEvidenceClient onChanged={changed} onPendingChange={pending} />,
  );
  await screen.findByText("No recent manual evidence.");
  click("Add manual evidence");
  fireEvent.change(screen.getByLabelText("Evidence excerpt"), {
    target: { value: "Keep this exact request" },
  });
  click("Save evidence");
  await screen.findByText("Evidence result unknown");
  h.capabilityError = true;
  view.rerender(
    <ManualEvidenceClient
      invalidation={1}
      onChanged={changed}
      onPendingChange={pending}
    />,
  );
  await screen.findByText("No recent manual evidence.");
  expect(
    screen.queryByRole("button", { name: "Retry exact command" }),
  ).toBeNull();
  expect(
    screen.getByRole("button", { name: "Refresh evidence" }),
  ).toHaveProperty("disabled", false);
  h.capabilityError = false;
  click("Refresh evidence");
  await screen.findByRole("button", { name: "Retry exact command" });
  expect(
    screen.getByRole("button", { name: "Add manual evidence" }),
  ).toHaveProperty("disabled", true);
  expect(writes).toBe(1);
  expect(pending.mock.calls).toEqual([[true]]);
  expect(changed).not.toHaveBeenCalled();
  click("Retry exact command");
  await screen.findByText("Evidence saved.");
  const commands = h.transport.mock.calls.filter(([, init]) => init?.method);
  expect(commands).toHaveLength(2);
  expect(commands[1]).toEqual(commands[0]);
  expect(pending.mock.calls).toEqual([[true], [true], [false]]);
  expect(changed).toHaveBeenCalledTimes(1);
});

it("loads older manual history independently of privacy and opens its exact current head for redaction", async () => {
  h.privacy = false;
  const older = {
    ...row,
    id: "22222222-2222-4222-8222-222222222222",
    excerpt: "Older retained observation",
    version: 7,
  };
  h.transport.mockImplementation(async (path, init) => {
    if (init?.method === "DELETE")
      return { localComplete: true, pendingDestinations: [] };
    if (path.endsWith(older.id)) return older;
    if (path.includes("cursor=")) return { items: [older], nextCursor: null };
    return { items: [row], nextCursor: "signed-page-two" };
  });
  render(<ManualEvidenceClient />);
  await screen.findByText(row.excerpt);
  click("Load older evidence");
  await screen.findByText(older.excerpt);
  fireEvent.click(
    screen.getAllByRole("button", { name: "Redact evidence" })[1],
  );
  await screen.findByText(/removes its local text/);
  click("Confirm redaction");
  await screen.findByText(/Removed locally/);
  const write = h.request.mock.calls.find(
    ([, init]) => init?.method === "DELETE",
  );
  expect(write?.[0]).toContain(older.id);
  expect(JSON.parse(write?.[1].body)).toEqual({ expectedVersion: 7 });
  expect(
    screen.queryByRole("button", { name: "Add manual evidence" }),
  ).toBeNull();
});

it("serializes older reads, retains safe rows on failure and explicitly retries the same page", async () => {
  let reject!: (cause: Error) => void;
  let attempt = 0;
  h.transport.mockImplementation(async (path) => {
    if (path.includes("cursor=")) {
      attempt++;
      if (attempt === 1)
        return new Promise((_, no) => {
          reject = no;
        });
      return {
        items: [{ ...row, id: "older", excerpt: "Older safe page" }],
        nextCursor: null,
      };
    }
    return { items: [row], nextCursor: "page-two" };
  });
  render(<ManualEvidenceClient />);
  await screen.findByText(row.excerpt);
  const more = screen.getByRole("button", { name: "Load older evidence" });
  act(() => {
    fireEvent.click(more);
    fireEvent.click(more);
  });
  expect(attempt).toBe(1);
  await act(async () => reject(Error("Older page unavailable")));
  expect(screen.getByText(row.excerpt)).toBeTruthy();
  click("Retry older evidence");
  await screen.findByText("Older safe page");
  const pages = h.request.mock.calls.filter(([path]) =>
    path.includes("cursor="),
  );
  expect(pages).toHaveLength(2);
  expect(pages[0][0]).toBe(pages[1][0]);
});
it.each(["workspace", "actor", "generation", "role"])(
  "discards a held history page after %s replacement",
  async (change) => {
    let resolve!: (value: unknown) => void;
    h.transport.mockImplementation(async (path) =>
      path.includes("cursor=")
        ? new Promise((yes) => {
            resolve = yes;
          })
        : { items: [row], nextCursor: "next" },
    );
    const view = render(<ManualEvidenceClient />);
    await screen.findByText(row.excerpt);
    click("Load older evidence");
    h.workspace = {
      ...h.workspace,
      actor: { ...h.workspace.actor },
      selectedWorkspace: { ...h.workspace.selectedWorkspace },
    };
    if (change === "workspace") h.workspace.selectedWorkspace.id = "other";
    if (change === "actor") h.workspace.actor.id = "other";
    if (change === "generation") h.workspace.generation++;
    if (change === "role") h.workspace.selectedWorkspace.role = "member";
    view.rerender(<ManualEvidenceClient />);
    await act(async () =>
      resolve({
        items: [{ ...row, id: "older", excerpt: "Obsolete private page" }],
        nextCursor: null,
      }),
    );
    expect(screen.queryByText("Obsolete private page")).toBeNull();
  },
);
it("invalidates an older held page when refreshing after source removal", async () => {
  let resolve!: (value: unknown) => void;
  let removed = false;
  h.transport.mockImplementation(async (path) =>
    path.includes("cursor=")
      ? new Promise((yes) => {
          resolve = yes;
        })
      : { items: removed ? [] : [row], nextCursor: removed ? null : "next" },
  );
  const view = render(<ManualEvidenceClient invalidation={0} />);
  await screen.findByText(row.excerpt);
  click("Load older evidence");
  removed = true;
  view.rerender(<ManualEvidenceClient invalidation={1} />);
  await screen.findByText("No recent manual evidence.");
  await act(async () =>
    resolve({
      items: [{ ...row, excerpt: "Erased page content" }],
      nextCursor: null,
    }),
  );
  expect(screen.queryByText("Erased page content")).toBeNull();
});

it("corrects an older page through its authoritative head and preserves uncertain keys through pagination", async () => {
  const old = {
    ...row,
    id: "22222222-2222-4222-8222-222222222222",
    excerpt: "Older correction target",
    version: 2,
  };
  let writes = 0;
  h.transport.mockImplementation(async (path, init) => {
    if (init?.method === "PATCH") {
      if (++writes === 1) throw Error("Lost correction response");
      return { id: old.id };
    }
    if (path.endsWith(old.id))
      return {
        ...old,
        version: 8,
        current_revision: 7,
        excerpt: "Exact older head",
      };
    if (path.includes("cursor=page-two"))
      return { items: [old], nextCursor: "page-three" };
    if (path.includes("cursor=page-three"))
      return { items: [], nextCursor: null };
    return { items: [row], nextCursor: "page-two" };
  });
  render(<ManualEvidenceClient />);
  await screen.findByText(row.excerpt);
  click("Load older evidence");
  await screen.findByText(old.excerpt);
  fireEvent.click(
    screen.getAllByRole("button", { name: "Correct evidence" })[1],
  );
  await screen.findByDisplayValue("Exact older head");
  fireEvent.change(screen.getByLabelText("Evidence excerpt"), {
    target: { value: "Reviewed correction" },
  });
  click("Save evidence");
  await screen.findByText("Lost correction response");
  click("Load older evidence");
  await act(async () => {});
  click("Retry exact command");
  await screen.findByText("Evidence saved.");
  const commands = h.request.mock.calls.filter(
    ([, init]) => init?.method === "PATCH",
  );
  expect(commands).toHaveLength(2);
  expect(commands[1]).toEqual(commands[0]);
  expect(JSON.parse(commands[0][1].body)).toMatchObject({
    expectedVersion: 8,
    excerpt: "Reviewed correction",
  });
});

it("keeps old manual evidence reachable when more than 100 newer unrelated records crowd the legacy list", async () => {
  h.privacy = false;
  const unrelated = Array.from({ length: 105 }, (_, index) => ({
    ...row,
    id: `provider-${index}`,
    kind: "competitor_ad",
    origin: "provider",
    excerpt: `Unrelated provider ${index}`,
  }));
  const all = [...unrelated, row];
  h.transport.mockImplementation(async (path) => {
    if (path.includes("?view=manual"))
      return {
        items: all.filter(
          (item) => item.kind === "manual_customer" && item.origin === "manual",
        ),
        nextCursor: null,
      };
    return all.slice(0, 100);
  });
  render(<ManualEvidenceClient />);
  await screen.findByText(row.excerpt);
  expect(screen.queryByText(/Unrelated provider/)).toBeNull();
  expect(screen.getByRole("button", { name: "Redact evidence" })).toBeTruthy();
  expect(
    h.request.mock.calls.some(([path]) =>
      path.includes("?view=manual&limit=25"),
    ),
  ).toBe(true);
});

it("shows the exact corrected head and revision before deliberately redacting a page-two selection", async () => {
  h.privacy = false;
  const old = {
    ...row,
    id: "22222222-2222-4222-8222-222222222222",
    excerpt: "Listed old page-two text",
  };
  const current = {
    ...old,
    excerpt: "Current corrected page-two text",
    version: 2,
    current_revision: 2,
    reference_url: "https://example.test/current",
    captured_at: "2026-12-16T01:02:03Z",
    observed_at: "2026-12-15T01:00:00Z",
  };
  h.transport.mockImplementation(async (path, init) =>
    init?.method === "DELETE"
      ? { localComplete: true, pendingDestinations: [] }
      : path.endsWith(old.id)
        ? current
        : path.includes("cursor=")
          ? { items: [old], nextCursor: null }
          : { items: [row], nextCursor: "older" },
  );
  render(<ManualEvidenceClient />);
  await screen.findByText(row.excerpt);
  click("Load older evidence");
  await screen.findByText(old.excerpt);
  fireEvent.click(
    screen.getAllByRole("button", { name: "Redact evidence" })[1],
  );
  const confirm = await screen.findByRole("region", {
    name: "Confirm evidence redaction",
  });
  expect(within(confirm).getByText(current.excerpt)).toBeTruthy();
  expect(within(confirm).getByText(/Revision 2.*Version 2/)).toBeTruthy();
  expect(within(confirm).getByText(/changed since/)).toBeTruthy();
  expect(
    within(confirm)
      .getByRole("link", { name: "Selected source reference" })
      .getAttribute("href"),
  ).toBe(current.reference_url);
  expect(within(confirm).getByText(current.captured_at)).toBeTruthy();
  expect(
    h.request.mock.calls.filter(([, init]) => init?.method === "DELETE"),
  ).toHaveLength(0);
  click("Confirm redaction");
  await screen.findByText(/Removed locally/);
  const writes = h.request.mock.calls.filter(
    ([, init]) => init?.method === "DELETE",
  );
  expect(writes).toHaveLength(1);
  expect(JSON.parse(writes[0][1].body)).toEqual({ expectedVersion: 2 });
});
it("retires an unsubmitted page-two redaction selection immediately on refresh", async () => {
  const old = {
    ...row,
    id: "22222222-2222-4222-8222-222222222222",
    excerpt: "Selected distant note",
  };
  h.transport.mockImplementation(async (path) =>
    path.endsWith(old.id)
      ? old
      : path.includes("cursor=")
        ? { items: [old], nextCursor: null }
        : { items: [row], nextCursor: "older" },
  );
  render(<ManualEvidenceClient />);
  await screen.findByText(row.excerpt);
  click("Load older evidence");
  await screen.findByText(old.excerpt);
  fireEvent.click(
    screen.getAllByRole("button", { name: "Redact evidence" })[1],
  );
  await screen.findByText("Redact this evidence?");
  click("Refresh evidence");
  expect(
    screen.queryByRole("button", { name: "Confirm redaction" }),
  ).toBeNull();
  await screen.findByText(row.excerpt);
  expect(screen.queryByText(old.excerpt)).toBeNull();
  expect(h.request.mock.calls.some(([, init]) => init?.method)).toBe(false);
});
it("keeps an uncertain deletion's exact command through refresh after its lost committed reply", async () => {
  h.privacy = false;
  let removed = false;
  let attempts = 0;
  h.transport.mockImplementation(async (path, init) => {
    if (init?.method === "DELETE") {
      removed = true;
      if (++attempts === 1) throw Error("Lost committed deletion reply");
      return { localComplete: true, pendingDestinations: [] };
    }
    if (path.endsWith(row.id)) return row;
    return { items: removed ? [] : [row], nextCursor: null };
  });
  render(<ManualEvidenceClient />);
  await screen.findByText(row.excerpt);
  click("Redact evidence");
  await screen.findByText("Redact this evidence?");
  click("Confirm redaction");
  await screen.findByText("Lost committed deletion reply");
  click("Refresh evidence");
  await screen.findByText("No recent manual evidence.");
  expect(
    screen.queryByRole("button", { name: "Confirm redaction" }),
  ).toBeNull();
  expect(screen.queryByText(row.excerpt)).toBeNull();
  expect(attempts).toBe(1);
  click("Retry exact command");
  await screen.findByText(/Removed locally/);
  const commands = h.request.mock.calls.filter(
    ([, init]) => init?.method === "DELETE",
  );
  expect(commands).toHaveLength(2);
  expect(commands[1]).toEqual(commands[0]);
});

it.each(["success", "failure"])(
  "discards a late redaction-detail %s after local invalidation",
  async (outcome) => {
    let finish!: (value: unknown) => void;
    let fail!: (cause: Error) => void;
    let removed = false;
    h.privacy = false;
    h.transport.mockImplementation(async (path) =>
      path.endsWith(row.id)
        ? new Promise((resolve, reject) => {
            finish = resolve;
            fail = reject;
          })
        : { items: removed ? [] : [row], nextCursor: null },
    );
    const view = render(<ManualEvidenceClient invalidation={0} />);
    await screen.findByText(row.excerpt);
    click("Redact evidence");
    removed = true;
    view.rerender(<ManualEvidenceClient invalidation={1} />);
    await screen.findByText("No recent manual evidence.");
    await act(async () =>
      outcome === "success"
        ? finish({ ...row, excerpt: "Obsolete selected detail" })
        : fail(Error("Obsolete detail failure")),
    );
    expect(
      screen.queryByRole("button", { name: "Confirm redaction" }),
    ).toBeNull();
    expect(
      screen.queryByText(/Obsolete selected detail|Obsolete detail failure/),
    ).toBeNull();
    expect(
      screen.getByRole("button", { name: "Refresh evidence" }),
    ).toHaveProperty("disabled", false);
    expect(h.request.mock.calls.some(([, init]) => init?.method)).toBe(false);
  },
);

const trend = {
  ...row,
  id: "33333333-3333-4333-8333-333333333333",
  kind: "trend_source",
  excerpt: "Private trend observation",
  windowStart: "2026-01-01T00:00:00Z",
  windowEnd: "2026-01-07T00:00:00Z",
  limitations: "Owner observation only",
};
function fillTrend() {
  fireEvent.change(screen.getByLabelText("Window start (UTC)"), {
    target: { value: trend.windowStart },
  });
  fireEvent.change(screen.getByLabelText("Window end (UTC)"), {
    target: { value: trend.windowEnd },
  });
  fireEvent.change(screen.getByLabelText("Limitations"), {
    target: { value: trend.limitations },
  });
}
it("creates explicit private trends and preserves exact metadata and key after a lost reply", async () => {
  h.manualTrends = true;
  let writes = 0;
  h.transport.mockImplementation(async (_path, init) => {
    if (init?.method === "POST") {
      if (++writes === 1) throw Error("Lost trend reply");
      return { id: trend.id };
    }
    return [];
  });
  render(<ManualEvidenceClient />);
  fireEvent.click(await screen.findByRole("button", { name: "Manual trends" }));
  fireEvent.click(
    await screen.findByRole("button", { name: "Add manual trend" }),
  );
  fireEvent.change(screen.getByLabelText("Evidence excerpt"), {
    target: { value: trend.excerpt },
  });
  fillTrend();
  expect(
    screen.getByRole("button", { name: "Customer evidence" }),
  ).toHaveProperty("disabled", true);
  click("Save evidence");
  await screen.findByText("Lost trend reply");
  click("Retry exact command");
  await screen.findByText("Evidence saved.");
  const sent = h.request.mock.calls.filter(
    ([, init]) => init?.method === "POST",
  );
  expect(sent).toHaveLength(2);
  expect(sent[1]).toEqual(sent[0]);
  expect(JSON.parse(sent[0][1].body)).toEqual({
    kind: "trend_source",
    sourceClass: "manual_observation",
    excerpt: trend.excerpt,
    referenceUrl: null,
    observedAt: null,
    windowStart: trend.windowStart,
    windowEnd: trend.windowEnd,
    limitations: trend.limitations,
  });
});
it("keeps manual trend history readable and removal available without authoring privacy, and rejects a customer head for a trend ID", async () => {
  h.manualTrends = true;
  h.privacy = false;
  h.transport.mockImplementation(async (path) =>
    path.includes(`/evidence/${trend.id}`)
      ? { ...row, id: trend.id }
      : [row, trend],
  );
  render(<ManualEvidenceClient />);
  await screen.findByText(row.excerpt);
  click("Manual trends");
  await screen.findByText(trend.excerpt);
  expect(screen.queryByText(row.excerpt)).toBeNull();
  expect(screen.queryByRole("button", { name: "Add manual trend" })).toBeNull();
  click("Redact evidence");
  await screen.findByText(/could not be verified/);
  expect(
    screen.queryByRole("button", { name: "Confirm redaction" }),
  ).toBeNull();
  expect(h.request.mock.calls.some(([, init]) => init?.method)).toBe(false);
});
it("keeps invalid trend windows and oversized UTF8 commands editable before any write", async () => {
  h.manualTrends = true;
  render(<ManualEvidenceClient />);
  fireEvent.click(await screen.findByRole("button", { name: "Manual trends" }));
  fireEvent.click(
    await screen.findByRole("button", { name: "Add manual trend" }),
  );
  fireEvent.change(screen.getByLabelText("Evidence excerpt"), {
    target: { value: "月".repeat(6000) },
  });
  fillTrend();
  fireEvent.change(screen.getByLabelText("Window end (UTC)"), {
    target: { value: "2025-01-01T00:00:00Z" },
  });
  click("Save evidence");
  await screen.findByRole("alert");
  expect(h.request.mock.calls.some(([, init]) => init?.method)).toBe(false);
  fireEvent.change(screen.getByLabelText("Window end (UTC)"), {
    target: { value: trend.windowEnd },
  });
  click("Save evidence");
  await screen.findByText(/16,384/);
  expect(screen.getByLabelText("Limitations")).toHaveProperty(
    "value",
    trend.limitations,
  );
  expect(h.request.mock.calls.some(([, init]) => init?.method)).toBe(false);
});

it("authors an explicit customer review while corrections preserve its classification", async () => {
  h.manualTrends = true;
  let saved = false;
  const review = { ...row, sourceClass: "manual_review" };
  h.transport.mockImplementation(async (path, init) => {
    if (init?.method) {
      saved = true;
      return { id: row.id };
    }
    return path.endsWith(`/evidence/${row.id}`)
      ? review
      : saved
        ? [review]
        : [];
  });
  render(<ManualEvidenceClient />);
  fireEvent.click(
    await screen.findByRole("button", { name: "Add manual evidence" }),
  );
  fireEvent.change(screen.getByLabelText("Evidence classification"), {
    target: { value: "manual_review" },
  });
  fireEvent.change(screen.getByLabelText("Evidence excerpt"), {
    target: { value: "Explicit review excerpt" },
  });
  click("Save evidence");
  await screen.findByText("Evidence saved.");
  expect(
    JSON.parse(
      h.request.mock.calls.find(([, init]) => init?.method === "POST")?.[1]
        .body,
    ),
  ).toMatchObject({ kind: "manual_customer", sourceClass: "manual_review" });
  click("Correct evidence");
  await screen.findByRole("region", { name: "Evidence editor" });
  expect(screen.queryByLabelText("Evidence classification")).toBeNull();
  fireEvent.change(screen.getByLabelText("Evidence excerpt"), {
    target: { value: "Reviewed correction" },
  });
  click("Save evidence");
  await screen.findByText("Evidence saved.");
  const body = JSON.parse(
    h.request.mock.calls.find(([, init]) => init?.method === "PATCH")?.[1].body,
  );
  expect(body).not.toHaveProperty("kind");
  expect(body).not.toHaveProperty("sourceClass");
});
it("requires explicit discard for dirty trend input and keeps an uncertain request locked when support disappears", async () => {
  h.manualTrends = true;
  h.transport.mockImplementation(async (_path, init) => {
    if (init?.method) throw Error("Trend outcome unknown");
    return [];
  });
  render(<ManualEvidenceClient />);
  fireEvent.click(await screen.findByRole("button", { name: "Manual trends" }));
  fireEvent.click(
    await screen.findByRole("button", { name: "Add manual trend" }),
  );
  fireEvent.change(screen.getByLabelText("Evidence excerpt"), {
    target: { value: "Keep this private draft" },
  });
  fillTrend();
  click("Close evidence editor");
  await screen.findByRole("region", { name: "Review trend dismissal" });
  click("Keep editing trend");
  expect(screen.getByDisplayValue("Keep this private draft")).toBeTruthy();
  click("Save evidence");
  await screen.findByText("Trend outcome unknown");
  const original = h.request.mock.calls.find(
    ([, init]) => init?.method === "POST",
  );
  h.manualTrends = false;
  click("Refresh evidence");
  await screen.findByText(/Manual trends are unavailable/);
  expect(
    screen.getByRole("button", { name: "Retry exact command" }),
  ).toHaveProperty("disabled", true);
  expect(
    h.request.mock.calls.filter(([, init]) => init?.method === "POST"),
  ).toHaveLength(1);
  h.manualTrends = true;
  click("Refresh evidence");
  await screen.findByRole("button", { name: "Add manual trend" });
  click("Retry exact command");
  await screen.findByText("Trend outcome unknown");
  expect(
    h.request.mock.calls.filter(([, init]) => init?.method === "POST")[1],
  ).toEqual(original);
});
it("keeps a held trend continuation out of customer history after explicit navigation", async () => {
  h.manualTrends = true;
  let finish!: (value: unknown) => void;
  h.transport.mockImplementation(async (path) =>
    path.includes("cursor=")
      ? new Promise((resolve) => {
          finish = resolve;
        })
      : path.includes("view=manual-trends")
        ? { items: [trend], nextCursor: "private-trend-cursor" }
        : { items: [row], nextCursor: null },
  );
  render(<ManualEvidenceClient />);
  fireEvent.click(await screen.findByRole("button", { name: "Manual trends" }));
  await screen.findByText(trend.excerpt);
  click("Load older evidence");
  click("Customer evidence");
  await screen.findByText(row.excerpt);
  await act(async () =>
    finish({
      items: [
        { ...trend, id: "late-trend", excerpt: "Obsolete private trend page" },
      ],
      nextCursor: null,
    }),
  );
  expect(screen.queryByText("Obsolete private trend page")).toBeNull();
  expect(screen.queryByText(trend.excerpt)).toBeNull();
});

it("opens authoritative trend observation timestamps in the required UTC input form without changing their instant", async () => {
  h.manualTrends = true;
  const current = { ...trend, observed_at: "2026-01-03 12:00:00+00" };
  h.transport.mockImplementation(async (path, init) =>
    init?.method
      ? { id: trend.id }
      : path.includes(`/evidence/${trend.id}`)
        ? current
        : [current],
  );
  render(<ManualEvidenceClient />);
  fireEvent.click(await screen.findByRole("button", { name: "Manual trends" }));
  await screen.findByText(trend.excerpt);
  click("Correct evidence");
  await screen.findByLabelText("Observed at (optional, UTC)");
  expect(screen.getByLabelText("Observed at (optional, UTC)")).toHaveProperty(
    "value",
    "2026-01-03T12:00:00.000Z",
  );
  click("Save evidence");
  await screen.findByText("Evidence saved.");
  const body = JSON.parse(
    h.request.mock.calls.find(([, init]) => init?.method === "PATCH")?.[1].body,
  );
  expect(body.observedAt).toBe("2026-01-03T12:00:00.000Z");
  expect(Date.parse(body.observedAt)).toBe(Date.parse(current.observed_at));
  expect(body).not.toHaveProperty("kind");
});
it("blocks metadata-blind customer corrections while enriched observation support is unavailable", async () => {
  const enriched = {
    ...row,
    windowStart: trend.windowStart,
    windowEnd: trend.windowEnd,
    limitations: "Saved customer observation limits",
  };
  h.transport.mockImplementation(async (path) =>
    path.endsWith(`/evidence/${row.id}`) ? enriched : [enriched],
  );
  render(<ManualEvidenceClient />);
  await screen.findByText(row.excerpt);
  click("Correct evidence");
  await screen.findByRole("region", { name: "Evidence editor" });
  expect(screen.getByLabelText("Limitations")).toHaveProperty(
    "value",
    enriched.limitations,
  );
  expect(screen.getByRole("button", { name: "Save evidence" })).toHaveProperty(
    "disabled",
    true,
  );
  click("Save evidence");
  expect(h.request.mock.calls.some(([, init]) => init?.method)).toBe(false);
});
it("rejects raw observation control characters and year zero while retaining a usable multiline excerpt", async () => {
  render(<ManualEvidenceClient />);
  fireEvent.click(
    await screen.findByRole("button", { name: "Add manual evidence" }),
  );
  fireEvent.change(screen.getByLabelText("Evidence excerpt"), {
    target: { value: "\u000bPrivate observation" },
  });
  click("Save evidence");
  await screen.findByRole("alert");
  expect(h.request.mock.calls.some(([, init]) => init?.method)).toBe(false);
  fireEvent.change(screen.getByLabelText("Evidence excerpt"), {
    target: { value: "Line one\n\tLine two" },
  });
  fireEvent.change(
    screen.getByLabelText("Observed at (optional, include timezone)"),
    { target: { value: "0000-01-01T00:00:00Z" } },
  );
  click("Save evidence");
  expect(h.request.mock.calls.some(([, init]) => init?.method)).toBe(false);
  fireEvent.change(
    screen.getByLabelText("Observed at (optional, include timezone)"),
    { target: { value: "" } },
  );
  click("Save evidence");
  await screen.findByText("Evidence saved.");
  expect(
    JSON.parse(
      h.request.mock.calls.find(([, init]) => init?.method === "POST")?.[1]
        .body,
    ).excerpt,
  ).toBe("Line one\n\tLine two");
});

it("shows enriched customer observation metadata and sends explicit null clears without changing classification", async () => {
  h.manualTrends = true;
  const enriched = {
    ...row,
    windowStart: trend.windowStart,
    windowEnd: trend.windowEnd,
    limitations: "Saved customer observation limits",
  };
  h.transport.mockImplementation(async (path, init) =>
    init?.method
      ? { id: row.id }
      : path.endsWith(`/evidence/${row.id}`)
        ? enriched
        : [enriched],
  );
  render(<ManualEvidenceClient />);
  await screen.findByText(row.excerpt);
  click("Correct evidence");
  await screen.findByLabelText("Limitations");
  expect(screen.getByLabelText("Limitations")).toHaveProperty(
    "value",
    enriched.limitations,
  );
  for (const label of ["Window start (UTC)", "Window end (UTC)", "Limitations"])
    fireEvent.change(screen.getByLabelText(label), { target: { value: "" } });
  expect(screen.getByLabelText("Limitations")).toBeTruthy();
  click("Save evidence");
  await screen.findByText("Evidence saved.");
  const body = JSON.parse(
    h.request.mock.calls.find(([, init]) => init?.method === "PATCH")?.[1].body,
  );
  expect(body).toMatchObject({
    expectedVersion: 1,
    windowStart: null,
    windowEnd: null,
    limitations: null,
  });
  expect(body).not.toHaveProperty("kind");
  expect(body).not.toHaveProperty("sourceClass");
});

it.each([false, true])(
  "keeps loaded evidence and readiness when reselecting the current history (trend=%s)",
  async (trends) => {
    h.manualTrends = true;
    h.transport.mockResolvedValue([row, trend]);
    render(<ManualEvidenceClient />);
    await screen.findByText(row.excerpt);
    if (trends) {
      click("Manual trends");
      await screen.findByText(trend.excerpt);
    }
    const reads = h.request.mock.calls.length;
    click(trends ? "Manual trends" : "Customer evidence");
    await act(async () => {});
    expect(screen.getByText(trends ? trend.excerpt : row.excerpt)).toBeTruthy();
    expect(
      screen.getByRole("button", {
        name: trends ? "Add manual trend" : "Add manual evidence",
      }),
    ).toBeTruthy();
    expect(h.request).toHaveBeenCalledTimes(reads);
  },
);

it.each(["create", "correct", "enriched-customer"])(
  "keeps dirty %s fields when Add is clicked during an evidence editor",
  async (mode) => {
    h.manualTrends = true;
    const current =
      mode === "enriched-customer"
        ? {
            ...trend,
            ...row,
            windowStart: trend.windowStart,
            windowEnd: trend.windowEnd,
            limitations: trend.limitations,
          }
        : trend;
    h.transport.mockImplementation(async (path) =>
      path.endsWith(current.id) ? current : [current],
    );
    render(<ManualEvidenceClient />);
    await screen.findByRole("button", { name: "Manual trends" });
    if (mode !== "enriched-customer") {
      click("Manual trends");
      await screen.findByText(trend.excerpt);
    }
    const add =
      mode === "enriched-customer" ? "Add manual evidence" : "Add manual trend";
    click(mode === "create" ? add : "Correct evidence");
    await screen.findByLabelText("Limitations");
    fireEvent.change(screen.getByLabelText("Evidence excerpt"), {
      target: { value: "Unsaved reviewed evidence" },
    });
    fireEvent.change(screen.getByLabelText("Limitations"), {
      target: { value: "Unsaved limits" },
    });
    click(add);
    expect(screen.getByDisplayValue("Unsaved reviewed evidence")).toBeTruthy();
    expect(screen.getByDisplayValue("Unsaved limits")).toBeTruthy();
    expect(h.request.mock.calls.some(([, init]) => init?.method)).toBe(false);
  },
);

it.each(["trend", "enriched-customer", "plain-customer"])(
  "permits exact redaction recovery without current trend capability for %s",
  async (mode) => {
    h.manualTrends = true;
    h.privacy = false;
    let deletes = 0;
    const current =
      mode === "trend"
        ? trend
        : mode === "enriched-customer"
          ? { ...row, limitations: "Known limitations" }
          : row;
    h.transport.mockImplementation(async (path, init) => {
      if (init?.method === "DELETE") {
        if (++deletes === 1) throw Error("Unknown removal outcome");
        return { localComplete: true, pendingDestinations: [] };
      }
      return path.endsWith(current.id) ? current : [current];
    });
    render(<ManualEvidenceClient />);
    await screen.findByRole("button", { name: "Manual trends" });
    if (mode === "trend") {
      click("Manual trends");
      await screen.findByText(trend.excerpt);
    }
    click("Redact evidence");
    await screen.findByRole("button", { name: "Confirm redaction" });
    click("Confirm redaction");
    await screen.findByText("Unknown removal outcome");
    h.capabilityError = true;
    click("Refresh evidence");
    const retry = await screen.findByRole("button", {
      name: "Retry exact command",
    });
    expect(retry).toHaveProperty("disabled", false);
    click("Retry exact command");
    await screen.findByText(
      "Removed locally. No downstream updates are pending.",
    );
    const commands = h.request.mock.calls.filter(
      ([, init]) => init?.method === "DELETE",
    );
    expect(commands).toHaveLength(2);
    expect(commands[1]).toEqual(commands[0]);
  },
);

it("asks before dismissing dirty enriched customer observation details", async () => {
  h.manualTrends = true;
  const current = {
    ...row,
    windowStart: trend.windowStart,
    windowEnd: trend.windowEnd,
    limitations: "Saved limits",
  };
  h.transport.mockImplementation(async (path) =>
    path.endsWith(row.id) ? current : [current],
  );
  render(<ManualEvidenceClient />);
  await screen.findByText(row.excerpt);
  click("Correct evidence");
  await screen.findByLabelText("Limitations");
  fireEvent.change(screen.getByLabelText("Limitations"), {
    target: { value: "Unsaved customer limits" },
  });
  click("Close evidence editor");
  expect(screen.getByDisplayValue("Unsaved customer limits")).toBeTruthy();
  click("Keep editing customer evidence");
  expect(screen.getByDisplayValue("Unsaved customer limits")).toBeTruthy();
});

it("keeps due evidence visible only for deliberate current-version removal", async () => {
  h.privacy = false;
  const expired = { ...row, expired: true, excerpt: "", reference_url: null };
  h.transport.mockImplementation(async (path, init) =>
    init?.method === "DELETE"
      ? { localComplete: true, pendingDestinations: [] }
      : path.endsWith(`/${row.id}`)
        ? expired
        : [expired],
  );
  render(<ManualEvidenceClient />);
  await screen.findByText(
    "Evidence retention expired. Content is unavailable. Removal remains available.",
  );
  expect(screen.queryByRole("button", { name: "Correct evidence" })).toBeNull();
  expect(screen.queryByText("Private observation")).toBeNull();
  click("Redact evidence");
  await screen.findByRole("button", { name: "Confirm redaction" });
  click("Confirm redaction");
  await screen.findByText(/Removed locally/);
  const write = h.transport.mock.calls.find(
    ([, init]) => init?.method === "DELETE",
  );
  expect(JSON.parse(write?.[1].body)).toEqual({ expectedVersion: 1 });
});
it("checks current expiry before opening a correction from a previously healthy list", async () => {
  h.transport.mockImplementation(async (path) =>
    path.endsWith(`/${row.id}`)
      ? { ...row, excerpt: "", reference_url: null, expired: true }
      : [row],
  );
  render(<ManualEvidenceClient />);
  await screen.findByText(row.excerpt);
  click("Correct evidence");
  await screen.findByRole("alert");
  expect(screen.queryByLabelText("Evidence excerpt")).toBeNull();
  expect(h.transport.mock.calls.some(([, init]) => init?.method)).toBe(false);
});

it("clears a previously open correction when refreshed history reports expiry without changing the version", async () => {
  let due = false;
  h.transport.mockImplementation(async (path) =>
    path.endsWith(`/${row.id}`)
      ? row
      : [
          {
            ...row,
            ...(due ? { expired: true, excerpt: "", reference_url: null } : {}),
          },
        ],
  );
  render(<ManualEvidenceClient />);
  await screen.findByText(row.excerpt);
  click("Correct evidence");
  await screen.findByLabelText("Evidence excerpt");
  due = true;
  click("Refresh evidence");
  await screen.findByText(/Evidence retention expired/);
  expect(screen.queryByLabelText("Evidence excerpt")).toBeNull();
  expect(h.transport.mock.calls.some(([, init]) => init?.method)).toBe(false);
});

it("clears known expired correction content and fences an older held same-scope history read", async () => {
  let finish!: (value: unknown) => void;
  h.transport.mockImplementation(async (path, init) => {
    if (init?.method)
      throw new ApiError("CONFLICT", "Content expired", 409, {
        content: "expired",
      });
    if (path.endsWith(`/${row.id}`)) return row;
    if (path.includes("cursor="))
      return new Promise((resolve) => {
        finish = resolve;
      });
    return { items: [row], nextCursor: "older-cursor" };
  });
  render(<ManualEvidenceClient />);
  await screen.findByText(row.excerpt);
  click("Correct evidence");
  await screen.findByLabelText("Evidence excerpt");
  click("Load older evidence");
  fireEvent.change(screen.getByLabelText("Evidence excerpt"), {
    target: { value: "An edited observation" },
  });
  click("Save evidence");
  await screen.findByText(/Evidence retention expired. Refresh evidence/);
  expect(screen.queryByLabelText("Evidence excerpt")).toBeNull();
  await act(async () => finish({ items: [row], nextCursor: null }));
  expect(screen.queryByText(row.excerpt)).toBeNull();
  expect(screen.queryByRole("button", { name: "Correct evidence" })).toBeNull();
});

it.each(["Correct evidence", "Redact evidence"])(
  "retires a visible healthy card immediately on exact due evidence read for %s",
  async (action) => {
    const expired = { ...row, excerpt: "", reference_url: null, expired: true };
    h.transport.mockImplementation(async (path) =>
      path.endsWith("/" + row.id) ? expired : [row],
    );
    render(<ManualEvidenceClient />);
    await screen.findByText(row.excerpt);
    await act(async () => {
      click(action);
    });
    expect(
      h.transport.mock.calls.some(([path]) => path.endsWith("/" + row.id)),
    ).toBe(true);
    expect(h.transport.mock.calls.some(([, init]) => init?.method)).toBe(false);
    expect(screen.queryByText(row.excerpt)).toBeNull();
    expect(
      document.querySelector('a[href="https://example.test/source"]'),
    ).toBeNull();
    expect(
      screen.queryByRole("button", { name: "Correct evidence" }),
    ).toBeNull();
  },
);
it.each(["expired", "healthy"])(
  "rechecks page two editor on known same-version %s after first-page reload",
  async (status) => {
    let second = false;
    const older = {
      ...row,
      id: "33333333-3333-4333-8333-333333333333",
      excerpt: "Older private excerpt",
      reference_url: null,
    };
    h.transport.mockImplementation(async (path) => {
      if (path.endsWith(older.id)) return older;
      if (path.includes("cursor="))
        return {
          items: [
            second && status === "expired"
              ? { ...older, expired: true, excerpt: "" }
              : older,
          ],
          nextCursor: null,
        };
      return { items: [row], nextCursor: "older-page" };
    });
    render(<ManualEvidenceClient />);
    await screen.findByText(row.excerpt);
    await act(async () => {
      click("Load older evidence");
    });
    const card = (await screen.findByText(older.excerpt)).closest("article");
    if (!card) throw Error("Expected the older evidence card");
    await act(async () => {
      fireEvent.click(
        within(card).getByRole("button", { name: "Correct evidence" }),
      );
    });
    expect(await screen.findByLabelText("Evidence excerpt")).toHaveProperty(
      "value",
      older.excerpt,
    );
    second = true;
    await act(async () => {
      click("Refresh evidence");
    });
    await screen.findByText(row.excerpt);
    await act(async () => {
      click("Load older evidence");
    });
    const field = screen.queryByLabelText(
      "Evidence excerpt",
    ) as HTMLTextAreaElement | null;
    expect(h.transport.mock.calls.some(([, init]) => init?.method)).toBe(false);
    if (status === "expired") {
      expect(screen.queryByText(/Evidence retention expired/)).toBeTruthy();
      expect(field).toBeNull();
    } else expect(field?.value).toBe(older.excerpt);
  },
);
