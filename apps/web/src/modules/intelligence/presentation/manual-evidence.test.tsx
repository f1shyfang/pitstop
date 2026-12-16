// @vitest-environment jsdom
import {
  act,
  cleanup,
  fireEvent,
  render,
  screen,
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
  h.capabilityError = false;
  h.request.mockImplementation((path, init) => {
    if (path.endsWith("/capabilities")) {
      if (h.capabilityError)
        return Promise.reject(Error("Capability read unavailable"));
      return Promise.resolve({ research: { privacy: h.privacy } });
    }
    return h.transport(path, init);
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
  expect(screen.getByText(/most recent 100/)).toBeTruthy();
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
