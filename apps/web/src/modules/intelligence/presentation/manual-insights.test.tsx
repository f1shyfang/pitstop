// @vitest-environment jsdom
import {
  act,
  cleanup,
  fireEvent,
  render,
  screen,
  waitFor,
  within,
} from "@testing-library/react";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import { ApiError } from "@/lib/client/api-fetch";
import { ManualInsightsClient } from "./manual-insights";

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
  rawHistory: false,
  privacy: true,
  manualTrends: false,
  workspace: {} as Workspace,
}));
vi.mock("@/lib/client/api-fetch", async (original) => ({
  ...(await original<typeof import("@/lib/client/api-fetch")>()),
  useWorkspaceApi: () => ({ request: h.request }),
}));
vi.mock("@/components/providers/workspace-provider", () => ({
  useWorkspace: () => h.workspace,
}));
const evidence = {
  id: "11111111-1111-4111-8111-111111111111",
  kind: "manual_customer",
  origin: "manual",
  excerpt: "Customer observation",
  current_revision: 3,
};
const insight = {
  id: "22222222-2222-4222-8222-222222222222",
  kind: "customer",
  derivation: "manual",
  title: "Saved insight",
  body: "Private insight body",
  status: "draft",
  version: 4,
  sources: [{ evidence_id: evidence.id, revision: 3 }],
};
beforeEach(() => {
  h.privacy = true;
  h.manualTrends = false;
  h.workspace = {
    status: "ready",
    actor: { id: "a" },
    selectedWorkspace: { id: "w", role: "owner" },
    generation: 1,
    current: () => h.workspace,
  };
  h.request.mockReset();
  h.transport.mockReset();
  h.rawHistory = false;
  // Existing command fixtures use the established collection array. Adapt only
  // those fixtures to the additive history envelope; raw history tests below
  // exercise the actual query, cursor and page responses directly.
  h.request.mockImplementation(async (path, init) => {
    const history = !init?.method && path.includes("/insights?");
    const value = await h.transport(
      history && !h.rawHistory ? path.split("?")[0] : path,
      init,
    );
    if (history && !h.rawHistory && Array.isArray(value)) {
      const kind = new URL(path, "https://local.test").searchParams.get("view");
      return {
        items: value.filter((item) => item.kind === kind),
        nextCursor: null,
      };
    }
    return value;
  });
  h.transport.mockImplementation(async (path, init) => {
    if (path.endsWith("/capabilities"))
      return { research: { privacy: h.privacy, manualTrends: h.manualTrends } };
    if (init?.method) return insight;
    if (path.endsWith(`/insights/${insight.id}`)) return insight;
    if (path.endsWith("/insights")) return [insight];
    if (path.endsWith(`/evidence/${evidence.id}`)) return evidence;
    return [evidence];
  });
});
afterEach(cleanup);
const click = (name: string) =>
  fireEvent.click(screen.getByRole("button", { name }));
it("authors customer drafts with exact selected revisions", async () => {
  render(<ManualInsightsClient />);
  await screen.findByText("Saved insight");
  click("Add customer insight");
  await screen.findByLabelText(/Customer observation/);
  fireEvent.change(screen.getByLabelText("Insight title"), {
    target: { value: "New insight" },
  });
  fireEvent.change(screen.getByLabelText("Insight body"), {
    target: { value: "New body" },
  });
  fireEvent.click(screen.getByLabelText(/Customer observation/));
  click("Save insight");
  await screen.findByText("Insight saved.");
  const write = h.request.mock.calls.find(([, i]) => i?.method === "POST");
  expect(JSON.parse(write?.[1].body)).toEqual({
    kind: "customer",
    title: "New insight",
    body: "New body",
    sources: [{ evidenceId: evidence.id, revision: 3 }],
  });
});
it("confirms acceptance of the exact loaded version", async () => {
  render(<ManualInsightsClient />);
  await screen.findByText("Saved insight");
  click("Open insight");
  await screen.findByRole("button", { name: "Accept insight" });
  click("Accept insight");
  expect(h.request.mock.calls.some(([, i]) => i?.method)).toBe(false);
  click("Confirm acceptance");
  await screen.findByText("Insight accepted.");
  expect(
    JSON.parse(h.request.mock.calls.find(([, i]) => i?.method)?.[1].body),
  ).toEqual({ action: "accept", expectedVersion: 4 });
});
it("preserves member reads and hides writes", async () => {
  h.workspace.selectedWorkspace.role = "member";
  render(<ManualInsightsClient />);
  await screen.findByText("Saved insight");
  click("Open insight");
  await screen.findByText("Private insight body");
  expect(screen.queryByRole("button", { name: "Edit insight" })).toBeNull();
  expect(
    screen.queryByRole("button", { name: "Add customer insight" }),
  ).toBeNull();
});
it("fails closed on privacy but preserves archive", async () => {
  h.privacy = false;
  render(<ManualInsightsClient />);
  await screen.findByText("Saved insight");
  expect(
    screen.queryByRole("button", { name: "Add customer insight" }),
  ).toBeNull();
  click("Open insight");
  await screen.findByText("Private insight body");
  expect(screen.queryByRole("button", { name: "Accept insight" })).toBeNull();
  click("Archive insight");
  click("Confirm archive");
  await screen.findByText("Insight archived.");
});
it("retries identical command then blocks stale CAS edits", async () => {
  let count = 0;
  const normal = implementation();
  h.transport.mockImplementation((path, init) => {
    if (init?.method) {
      count++;
      return Promise.reject(
        count === 1
          ? Error("Connection lost")
          : new ApiError("CONFLICT", "Version changed", 409),
      );
    }
    return normal(path, init);
  });
  render(<ManualInsightsClient />);
  await screen.findByText("Saved insight");
  click("Open insight");
  await screen.findByRole("button", { name: "Edit insight" });
  click("Edit insight");
  await screen.findByRole("button", { name: "Save insight" });
  click("Save insight");
  await screen.findByText("Connection lost");
  click("Retry exact command");
  await screen.findByText("Version changed");
  const writes = h.request.mock.calls.filter(([, i]) => i?.method);
  expect(writes[0]).toEqual(writes[1]);
  expect(
    (screen.getByRole("button", { name: "Save insight" }) as HTMLButtonElement)
      .disabled,
  ).toBe(true);
  click("Refresh insights");
  await screen.findByDisplayValue("Private insight body");
  expect(screen.getByRole("button", { name: "Save insight" })).toHaveProperty(
    "disabled",
    true,
  );
  expect(
    screen.getByText(/Close and reload before another change/),
  ).toBeTruthy();
});
it("discards late details on evidence generation change and clears role state", async () => {
  let resolve!: (v: unknown) => void;
  const normal = implementation();
  h.transport.mockImplementation((path, init) =>
    path.endsWith(`/insights/${insight.id}`)
      ? new Promise((r) => {
          resolve = r;
        })
      : normal(path, init),
  );
  const view = render(<ManualInsightsClient evidenceGeneration={0} />);
  await screen.findByText("Saved insight");
  click("Open insight");
  await waitFor(() => expect(resolve).toBeTruthy());
  view.rerender(<ManualInsightsClient evidenceGeneration={1} />);
  await act(async () => resolve(insight));
  expect(screen.queryByText("Private insight body")).toBeNull();
  h.workspace = {
    ...h.workspace,
    selectedWorkspace: { id: "w", role: "member" },
  };
  view.rerender(<ManualInsightsClient evidenceGeneration={1} />);
  expect(
    screen.queryByRole("button", { name: "Add customer insight" }),
  ).toBeNull();
});
it("does not replace changed citation revisions and requires explicit reselection", async () => {
  const normal = implementation();
  h.transport.mockImplementation((path, init) =>
    path.endsWith(`/evidence/${evidence.id}`)
      ? Promise.resolve({
          ...evidence,
          current_revision: 5,
          excerpt: "Corrected source",
        })
      : normal(path, init),
  );
  render(<ManualInsightsClient />);
  await screen.findByText("Saved insight");
  click("Open insight");
  await screen.findByText(/Source revision unavailable/);
  expect(
    (
      screen.getByRole("button", {
        name: "Accept insight",
      }) as HTMLButtonElement
    ).disabled,
  ).toBe(true);
  click("Edit insight");
  await screen.findByRole("button", { name: "Save insight" });
  expect(
    (screen.getByRole("button", { name: "Save insight" }) as HTMLButtonElement)
      .disabled,
  ).toBe(true);
  expect(
    (screen.getByLabelText(/Corrected source/) as HTMLInputElement).checked,
  ).toBe(false);
  fireEvent.click(screen.getByLabelText(/Corrected source/));
  click("Save insight");
  await screen.findByText("Insight saved.");
  const write = h.request.mock.calls.find(([, i]) => i?.method);
  expect(JSON.parse(write?.[1].body)).toMatchObject({
    action: "edit",
    expectedVersion: 4,
    sources: [{ evidenceId: evidence.id, revision: 5 }],
  });
});
it("fetches cited sources outside the recent cutoff by exact id", async () => {
  const normal = implementation();
  h.transport.mockImplementation((path, init) =>
    path.endsWith("/evidence") ? Promise.resolve([]) : normal(path, init),
  );
  render(<ManualInsightsClient />);
  await screen.findByText("Saved insight");
  click("Open insight");
  await screen.findByText(/Customer observation/);
  expect(
    h.request.mock.calls.some(([path]) =>
      path.endsWith(`/evidence/${evidence.id}`),
    ),
  ).toBe(true);
  expect(
    (
      screen.getByRole("button", {
        name: "Accept insight",
      }) as HTMLButtonElement
    ).disabled,
  ).toBe(false);
});
it("keeps reads and archive when capability reads fail and clears drafts on actor change", async () => {
  const normal = implementation();
  h.transport.mockImplementation((path, init) =>
    path.endsWith("/capabilities")
      ? Promise.reject(Error("Unavailable"))
      : normal(path, init),
  );
  const view = render(<ManualInsightsClient />);
  await screen.findByText("Saved insight");
  expect(
    screen.queryByRole("button", { name: "Add customer insight" }),
  ).toBeNull();
  click("Open insight");
  await screen.findByText("Private insight body");
  expect(screen.getByRole("button", { name: "Archive insight" })).toBeTruthy();
  h.workspace = { ...h.workspace, actor: { id: "other" } };
  view.rerender(<ManualInsightsClient />);
  expect(screen.queryByText("Private insight body")).toBeNull();
});
it("preserves readable detail when the recent evidence read fails", async () => {
  const normal = implementation();
  h.transport.mockImplementation((path, init) =>
    path.endsWith("/evidence")
      ? Promise.reject(Error("Evidence unavailable"))
      : normal(path, init),
  );
  render(<ManualInsightsClient />);
  await screen.findByText("Saved insight");
  click("Open insight");
  await screen.findByText("Private insight body");
});

function implementation() {
  const value = h.transport.getMockImplementation();
  if (!value) throw Error("Missing mock implementation");
  return value;
}
it("unmounts private state and ignores held reads while an evidence write is unresolved", async () => {
  let finish!: (value: unknown) => void;
  const normal = implementation();
  h.transport.mockImplementation((path, init) =>
    path.endsWith(`/insights/${insight.id}`)
      ? new Promise((resolve) => {
          finish = resolve;
        })
      : normal(path, init),
  );
  const view = render(<ManualInsightsClient />);
  await screen.findByText("Saved insight");
  click("Open insight");
  await waitFor(() => expect(finish).toBeTruthy());
  view.rerender(<ManualInsightsClient evidencePending />);
  expect(screen.queryByText("Saved insight")).toBeNull();
  await act(async () => finish(insight));
  expect(screen.queryByText("Private insight body")).toBeNull();
  view.rerender(
    <ManualInsightsClient evidencePending={false} evidenceGeneration={1} />,
  );
  await screen.findByText("Saved insight");
  expect(screen.queryByText("Private insight body")).toBeNull();
});
it("preserves an uncertain command and exact retry across evidence refresh", async () => {
  let writes = 0;
  const normal = implementation();
  h.transport.mockImplementation((path, init) =>
    init?.method
      ? ++writes === 1
        ? Promise.reject(Error("Lost insight response"))
        : Promise.resolve(insight)
      : normal(path, init),
  );
  const view = render(<ManualInsightsClient />);
  await screen.findByText("Saved insight");
  click("Open insight");
  await screen.findByRole("button", { name: "Edit insight" });
  click("Edit insight");
  await screen.findByRole("button", { name: "Save insight" });
  click("Save insight");
  await screen.findByText("Lost insight response");
  view.rerender(<ManualInsightsClient evidenceGeneration={1} />);
  expect(screen.queryByDisplayValue("Private insight body")).toBeNull();
  await waitFor(() =>
    expect(
      (
        screen.getByRole("button", {
          name: "Retry exact command",
        }) as HTMLButtonElement
      ).disabled,
    ).toBe(false),
  );
  click("Retry exact command");
  await screen.findByText("Insight saved.");
  const calls = h.request.mock.calls.filter(([, init]) => init?.method);
  expect(calls[1]).toEqual(calls[0]);
});
it("treats failed exact citation reads as unavailable despite a matching recent row", async () => {
  const normal = implementation();
  h.transport.mockImplementation((path, init) =>
    path.endsWith(`/evidence/${evidence.id}`)
      ? Promise.reject(Error("Citation read failed"))
      : normal(path, init),
  );
  render(<ManualInsightsClient />);
  await screen.findByText("Saved insight");
  click("Open insight");
  await screen.findByText("Private insight body");
  expect(screen.queryByText(/Customer observation/)).toBeNull();
  expect(
    (
      screen.getByRole("button", {
        name: "Accept insight",
      }) as HTMLButtonElement
    ).disabled,
  ).toBe(true);
  expect(screen.getByRole("button", { name: "Reload insight" })).toBeTruthy();
});
it("retains in-flight completion across evidence pending transitions", async () => {
  let finish!: (value: unknown) => void;
  const normal = implementation();
  h.transport.mockImplementation((path, init) =>
    init?.method
      ? new Promise((resolve) => {
          finish = resolve;
        })
      : normal(path, init),
  );
  const view = render(<ManualInsightsClient />);
  await screen.findByText("Saved insight");
  click("Open insight");
  await screen.findByRole("button", { name: "Accept insight" });
  click("Accept insight");
  click("Confirm acceptance");
  view.rerender(
    <ManualInsightsClient evidencePending evidenceGeneration={1} />,
  );
  expect(screen.queryByText("Private insight body")).toBeNull();
  await act(async () => finish(insight));
  view.rerender(<ManualInsightsClient evidenceGeneration={2} />);
  await screen.findByText("Insight accepted.");
  expect(h.request.mock.calls.filter(([, init]) => init?.method)).toHaveLength(
    1,
  );
  expect(
    screen.queryByRole("button", { name: "Retry exact command" }),
  ).toBeNull();
});
it("clears a pending command after confirmed redaction of its citation", async () => {
  const normal = implementation();
  h.transport.mockImplementation((path, init) =>
    init?.method
      ? Promise.reject(Error("Uncertain insight"))
      : normal(path, init),
  );
  const view = render(<ManualInsightsClient />);
  await screen.findByText("Saved insight");
  click("Open insight");
  await screen.findByRole("button", { name: "Accept insight" });
  click("Accept insight");
  click("Confirm acceptance");
  await screen.findByText("Uncertain insight");
  view.rerender(
    <ManualInsightsClient
      evidenceGeneration={1}
      redactedEvidenceId={evidence.id}
    />,
  );
  await screen.findByText(/pending insight command was cleared/);
  expect(
    screen.queryByRole("button", { name: "Retry exact command" }),
  ).toBeNull();
  expect(screen.queryByText("Private insight body")).toBeNull();
});
it("reads exact citations sequentially and avoids a recent source request for detail", async () => {
  const normal = implementation();
  let active = 0;
  let maximum = 0;
  const sources = Array.from({ length: 8 }, (_, index) => ({
    evidence_id: `source-${index}`,
    revision: 3,
  }));
  h.transport.mockImplementation(async (path, init) => {
    if (path.endsWith(`/insights/${insight.id}`))
      return { ...insight, sources };
    if (path.includes("/evidence/")) {
      active++;
      maximum = Math.max(maximum, active);
      await Promise.resolve();
      active--;
      return { ...evidence, id: path.split("/").at(-1) };
    }
    return normal(path, init);
  });
  render(<ManualInsightsClient />);
  await screen.findByText("Saved insight");
  click("Open insight");
  await screen.findByText("Private insight body");
  expect(maximum).toBe(1);
  expect(
    h.request.mock.calls.some(([path]) => path.endsWith("/evidence")),
  ).toBe(false);
});
it("reports evidence list failure and retries choices while preserving the draft", async () => {
  const normal = implementation();
  let available = false;
  h.transport.mockImplementation((path, init) =>
    path.endsWith("/evidence") && !available
      ? Promise.reject(Error("Source list unavailable"))
      : normal(path, init),
  );
  render(<ManualInsightsClient />);
  await screen.findByText("Saved insight");
  click("Add customer insight");
  await screen.findByText(/Evidence could not be loaded/);
  fireEvent.change(screen.getByLabelText("Insight title"), {
    target: { value: "Retained draft" },
  });
  available = true;
  click("Reload evidence choices");
  await screen.findByLabelText(/Customer observation/);
  expect(screen.getByDisplayValue("Retained draft")).toBeTruthy();
});
it("clears derived content when an exact citation reports removal and keeps recovery", async () => {
  const normal = implementation();
  h.transport.mockImplementation((path, init) =>
    path.endsWith(`/evidence/${evidence.id}`)
      ? Promise.reject(new ApiError("NOT_FOUND", "Source removed", 404))
      : normal(path, init),
  );
  render(<ManualInsightsClient />);
  await screen.findByText("Saved insight");
  click("Open insight");
  await screen.findByText(/Some citations could not be loaded/);
  expect(screen.queryByText("Private insight body")).toBeNull();
  expect(screen.getByRole("button", { name: "Reload insight" })).toBeTruthy();
});

it.each(["Accept insight", "Archive insight"])(
  "cancels %s confirmation before editing",
  async (action) => {
    render(<ManualInsightsClient />);
    await screen.findByText("Saved insight");
    click("Open insight");
    await screen.findByText("Private insight body");
    click(action);
    expect(screen.getByRole("button", { name: /^Confirm/ })).toBeTruthy();
    click("Edit insight");
    await screen.findByLabelText("Insight title");
    expect(screen.queryByRole("button", { name: /^Confirm/ })).toBeNull();
    expect(h.request.mock.calls.some(([, init]) => init?.method)).toBe(false);
  },
);

it.each(["edit", "reload"])(
  "rechecks exact saved citations on %s without substituting new revisions",
  async (stage) => {
    let corrected = false;
    const normal = implementation();
    const next = {
      ...evidence,
      current_revision: 4,
      excerpt: "Revised statement",
    };
    h.transport.mockImplementation((path, init) => {
      if (corrected && path.endsWith(`/evidence/${evidence.id}`))
        return Promise.resolve(next);
      if (corrected && path.endsWith("/evidence"))
        return Promise.resolve([next]);
      return normal(path, init);
    });
    render(<ManualInsightsClient />);
    await screen.findByText("Saved insight");
    click("Open insight");
    await screen.findByText("Private insight body");
    corrected = stage === "edit";
    click("Edit insight");
    await screen.findByLabelText("Insight title");
    if (stage === "reload") {
      corrected = true;
      click("Reload evidence choices");
    }
    const revised = await screen.findByLabelText(/Revised statement/);
    expect((revised as HTMLInputElement).checked).toBe(false);
    expect(
      (
        screen.getByRole("button", {
          name: "Save insight",
        }) as HTMLButtonElement
      ).disabled,
    ).toBe(true);
    fireEvent.click(revised);
    expect(
      (
        screen.getByRole("button", {
          name: "Save insight",
        }) as HTMLButtonElement
      ).disabled,
    ).toBe(false);
  },
);

it("suspends unsaved text during an unrelated evidence change and restores it after checking citations", async () => {
  const view = render(<ManualInsightsClient />);
  await screen.findByText("Saved insight");
  click("Open insight");
  await screen.findByText("Private insight body");
  click("Edit insight");
  fireEvent.change(await screen.findByLabelText("Insight body"), {
    target: { value: "My unsaved interpretation" },
  });
  view.rerender(<ManualInsightsClient evidencePending />);
  expect(screen.queryByDisplayValue("My unsaved interpretation")).toBeNull();
  view.rerender(<ManualInsightsClient evidenceGeneration={1} />);
  await screen.findByDisplayValue("My unsaved interpretation");
  expect(
    (screen.getByLabelText(/Customer observation/) as HTMLInputElement).checked,
  ).toBe(true);
  view.rerender(
    <ManualInsightsClient
      evidenceGeneration={2}
      redactedEvidenceId={evidence.id}
    />,
  );
  await screen.findByText("Saved insight");
  expect(screen.queryByDisplayValue("My unsaved interpretation")).toBeNull();
  expect(screen.queryByText("Private insight body")).toBeNull();
});

it("clears derived text and excerpts on a redacted receipt after an uncertain edit", async () => {
  let writes = 0;
  const normal = implementation();
  h.transport.mockImplementation(async (path, init) => {
    if (init?.method) {
      if (++writes === 1) throw Error("Edit outcome unknown");
      throw new ApiError("CONFLICT", "Receipt no longer available", 409, {
        receipt: "redacted",
      });
    }
    if (writes === 2 && path.endsWith("/insights")) return [];
    return normal(path, init);
  });
  render(<ManualInsightsClient />);
  await screen.findByText("Saved insight");
  click("Open insight");
  await screen.findByText("Private insight body");
  click("Edit insight");
  await screen.findByLabelText("Insight title");
  click("Save insight");
  await screen.findByText("Edit outcome unknown");
  click("Retry exact command");
  await screen.findByText(/redact/i);
  expect(screen.queryByDisplayValue("Private insight body")).toBeNull();
  expect(screen.queryByText(/Customer observation/)).toBeNull();
  expect(screen.queryByText("Saved insight")).toBeNull();
  expect(
    screen.queryByRole("button", { name: "Retry exact command" }),
  ).toBeNull();
});

it("replaces an obsolete list title on detail load and removes an archived record on reload", async () => {
  let archived = false;
  const normal = implementation();
  h.transport.mockImplementation(async (path, init) =>
    path.endsWith(`/insights/${insight.id}`)
      ? {
          ...insight,
          version: archived ? 6 : 5,
          status: archived ? "archived" : "draft",
          title: "Current interpretation",
        }
      : normal(path, init),
  );
  render(<ManualInsightsClient />);
  await screen.findByText("Saved insight");
  click("Open insight");
  await screen.findByText("Private insight body");
  expect(screen.queryByText("Saved insight")).toBeNull();
  expect(screen.getAllByText("Current interpretation")).toHaveLength(2);
  archived = true;
  click("Reload insight");
  await screen.findByText(/archived · Version 6/);
  expect(screen.queryByRole("button", { name: "Open insight" })).toBeNull();
  expect(screen.getAllByText("Current interpretation")).toHaveLength(1);
});

it("caps selection at 100 unique exact citations while allowing replacement", async () => {
  const normal = implementation();
  const many = Array.from({ length: 100 }, (_, index) => ({
    ...evidence,
    id: `bulk-${index}`,
    excerpt: `Statement ${index}`,
    current_revision: 4,
  }));
  let refreshed = false;
  h.transport.mockImplementation((path, init) => {
    if (path.endsWith("/evidence"))
      return Promise.resolve(
        refreshed
          ? [{ ...evidence, id: "extra", excerpt: "Extra statement" }]
          : many,
      );
    if (path.includes("/evidence/bulk-"))
      return Promise.resolve(many.find((row) => path.endsWith(`/${row.id}`)));
    return normal(path, init);
  });
  render(<ManualInsightsClient />);
  await screen.findByText("Saved insight");
  click("Add customer insight");
  await screen.findByLabelText(/Statement 0 ·/);
  fireEvent.change(screen.getByLabelText("Insight title"), {
    target: { value: "Large cited draft" },
  });
  fireEvent.change(screen.getByLabelText("Insight body"), {
    target: { value: "A manual interpretation" },
  });
  for (const checkbox of screen.getAllByRole("checkbox"))
    fireEvent.click(checkbox);
  refreshed = true;
  click("Reload evidence choices");
  const extra = await screen.findByLabelText(/Extra statement/);
  expect(extra).toHaveProperty("disabled", true);
  expect(screen.getByText("100 of 100 citations selected.")).toBeTruthy();
  fireEvent.click(screen.getByLabelText(/Statement 0 ·/));
  expect(extra).toHaveProperty("disabled", false);
  fireEvent.click(extra);
  click("Save insight");
  await screen.findByText("Insight saved.");
  const body = JSON.parse(
    h.request.mock.calls.find(([, init]) => init?.method === "POST")?.[1].body,
  );
  expect(body.sources).toHaveLength(100);
  expect(
    new Set(body.sources.map((ref: { evidenceId: string }) => ref.evidenceId))
      .size,
  ).toBe(100);
  expect(body.sources).not.toContainEqual({
    evidenceId: "bulk-0",
    revision: 4,
  });
  expect(body.sources).toContainEqual({ evidenceId: "extra", revision: 3 });
});
it("rechecks corrected selected heads when resuming an unsaved draft", async () => {
  const normal = implementation();
  let corrected = false;
  h.transport.mockImplementation((path, init) =>
    path.endsWith(`/evidence/${evidence.id}`) && corrected
      ? Promise.resolve({
          ...evidence,
          current_revision: 4,
          excerpt: "Corrected during suspension",
        })
      : normal(path, init),
  );
  const view = render(<ManualInsightsClient />);
  await screen.findByText("Saved insight");
  click("Open insight");
  await screen.findByText("Private insight body");
  click("Edit insight");
  fireEvent.change(await screen.findByLabelText("Insight body"), {
    target: { value: "Retained local draft" },
  });
  view.rerender(<ManualInsightsClient evidencePending />);
  corrected = true;
  view.rerender(<ManualInsightsClient evidenceGeneration={1} />);
  await screen.findByDisplayValue("Retained local draft");
  const changed = screen.getByLabelText(/Corrected during suspension/);
  expect(changed).toHaveProperty("checked", false);
  expect(screen.getByRole("button", { name: "Save insight" })).toHaveProperty(
    "disabled",
    true,
  );
  fireEvent.click(changed);
  expect(screen.getByRole("button", { name: "Save insight" })).toHaveProperty(
    "disabled",
    false,
  );
});
it("keeps a suspended draft hidden until privacy and exact reads recover", async () => {
  const normal = implementation();
  let unavailable = false;
  h.transport.mockImplementation((path, init) =>
    unavailable && path.endsWith(`/evidence/${evidence.id}`)
      ? Promise.reject(Error("Exact read unavailable"))
      : normal(path, init),
  );
  const view = render(<ManualInsightsClient />);
  await screen.findByText("Saved insight");
  click("Open insight");
  await screen.findByText("Private insight body");
  click("Edit insight");
  fireEvent.change(await screen.findByLabelText("Insight body"), {
    target: { value: "Hidden local draft" },
  });
  view.rerender(<ManualInsightsClient evidencePending />);
  unavailable = true;
  view.rerender(<ManualInsightsClient evidenceGeneration={1} />);
  await screen.findByRole("button", { name: "Recheck draft sources" });
  expect(screen.queryByDisplayValue("Hidden local draft")).toBeNull();
  unavailable = false;
  click("Recheck draft sources");
  await screen.findByDisplayValue("Hidden local draft");
});
it("purges the resumed draft on authoritative source removal and notifies only current scope", async () => {
  const normal = implementation();
  let removed = false;
  const redacted = vi.fn();
  h.transport.mockImplementation((path, init) =>
    removed && path.endsWith(`/evidence/${evidence.id}`)
      ? Promise.reject(new ApiError("NOT_FOUND", "Removed", 404))
      : normal(path, init),
  );
  const view = render(<ManualInsightsClient onRedacted={redacted} />);
  await screen.findByText("Saved insight");
  click("Open insight");
  await screen.findByText("Private insight body");
  click("Edit insight");
  fireEvent.change(await screen.findByLabelText("Insight body"), {
    target: { value: "Removed-source local draft" },
  });
  view.rerender(<ManualInsightsClient onRedacted={redacted} evidencePending />);
  removed = true;
  view.rerender(
    <ManualInsightsClient onRedacted={redacted} evidenceGeneration={1} />,
  );
  await waitFor(() => expect(redacted).toHaveBeenCalledTimes(1));
  expect(screen.queryByDisplayValue("Removed-source local draft")).toBeNull();
  expect(screen.queryByText("Saved insight")).toBeNull();
  expect(screen.queryByText(/Customer observation/)).toBeNull();
});

it("does not restore suspended text while the privacy capability is unavailable", async () => {
  const view = render(<ManualInsightsClient />);
  await screen.findByText("Saved insight");
  click("Open insight");
  await screen.findByText("Private insight body");
  click("Edit insight");
  fireEvent.change(await screen.findByLabelText("Insight body"), {
    target: { value: "Privacy-gated draft" },
  });
  view.rerender(<ManualInsightsClient evidencePending />);
  h.privacy = false;
  view.rerender(<ManualInsightsClient evidenceGeneration={1} />);
  await screen.findByRole("button", { name: "Recheck draft sources" });
  expect(screen.queryByDisplayValue("Privacy-gated draft")).toBeNull();
  expect(
    screen.getByRole("button", { name: "Recheck draft sources" }),
  ).toHaveProperty("disabled", true);
  h.privacy = true;
  click("Refresh insights");
  await screen.findByDisplayValue("Privacy-gated draft");
});
it("preserves dirty text through an explicit insight refresh", async () => {
  render(<ManualInsightsClient />);
  await screen.findByText("Saved insight");
  click("Open insight");
  await screen.findByText("Private insight body");
  click("Edit insight");
  fireEvent.change(await screen.findByLabelText("Insight body"), {
    target: { value: "My unsaved correction" },
  });
  expect(screen.getByRole("button", { name: "Reload insight" })).toHaveProperty(
    "disabled",
    true,
  );
  click("Refresh insights");
  await screen.findByDisplayValue("My unsaved correction");
  expect(screen.getByLabelText(/Customer observation/)).toHaveProperty(
    "checked",
    true,
  );
});
it("ignores an obsolete removed-source result after actor replacement", async () => {
  const normal = implementation();
  let finish!: (value: unknown) => void;
  let check = false;
  const redacted = vi.fn();
  h.transport.mockImplementation((path, init) =>
    check && path.endsWith(`/evidence/${evidence.id}`)
      ? new Promise((_, reject) => {
          finish = reject;
        })
      : normal(path, init),
  );
  const view = render(<ManualInsightsClient onRedacted={redacted} />);
  await screen.findByText("Saved insight");
  click("Open insight");
  await screen.findByText("Private insight body");
  check = true;
  click("Edit insight");
  await waitFor(() => expect(finish).toBeTruthy());
  h.workspace = { ...h.workspace, actor: { id: "replacement" } };
  view.rerender(<ManualInsightsClient onRedacted={redacted} />);
  await act(async () => finish(new ApiError("NOT_FOUND", "Removed", 404)));
  expect(redacted).not.toHaveBeenCalled();
  expect(screen.queryByText("Private insight body")).toBeNull();
});
it("clears an uncertain command when resumed exact heads confirm source removal", async () => {
  const normal = implementation();
  let removed = false;
  const redacted = vi.fn();
  h.transport.mockImplementation((path, init) => {
    if (init?.method) return Promise.reject(Error("Unknown command outcome"));
    if (removed && path.endsWith(`/evidence/${evidence.id}`))
      return Promise.reject(new ApiError("NOT_FOUND", "Removed source", 404));
    return normal(path, init);
  });
  const view = render(<ManualInsightsClient onRedacted={redacted} />);
  await screen.findByText("Saved insight");
  click("Open insight");
  await screen.findByText("Private insight body");
  click("Edit insight");
  await screen.findByLabelText("Insight title");
  click("Save insight");
  await screen.findByText("Unknown command outcome");
  removed = true;
  view.rerender(
    <ManualInsightsClient onRedacted={redacted} evidenceGeneration={1} />,
  );
  await waitFor(() => expect(redacted).toHaveBeenCalledTimes(1));
  expect(
    screen.queryByRole("button", { name: "Retry exact command" }),
  ).toBeNull();
  expect(screen.queryByDisplayValue("Private insight body")).toBeNull();
});

it.each(["correction", "archive", "edit"])(
  "closes an obsolete detail before another command after %s",
  async (operation) => {
    const normal = implementation();
    let updated = false;
    const previous = { ...insight, status: "accepted" };
    const next = {
      ...insight,
      status: operation === "correction" ? "stale" : "draft",
      version: 5,
      body: "Newly confirmed version",
    };
    h.transport.mockImplementation(async (path, init) => {
      if (path.endsWith("/insights"))
        return updated ? (operation === "archive" ? [] : [next]) : [previous];
      if (path.endsWith(`/insights/${insight.id}`) && !init?.method)
        return updated ? next : previous;
      if (
        path.endsWith(`/evidence/${evidence.id}`) &&
        updated &&
        operation === "correction"
      )
        return { ...evidence, current_revision: 4 };
      return normal(path, init);
    });
    const view = render(<ManualInsightsClient />);
    await screen.findByText("Saved insight");
    click("Open insight");
    await screen.findByText("Private insight body");
    updated = true;
    if (operation === "correction") {
      view.rerender(<ManualInsightsClient evidencePending />);
      view.rerender(<ManualInsightsClient evidenceGeneration={1} />);
    } else click("Refresh insights");
    await waitFor(() => {
      expect(screen.queryByText("Loading insights…")).toBeNull();
      expect(screen.queryByText("Private insight body")).toBeNull();
    });
    expect(
      screen.queryByRole("button", { name: "Archive insight" }),
    ).toBeNull();
    expect(screen.queryByRole("button", { name: "Edit insight" })).toBeNull();
    if (operation === "archive") {
      await screen.findByText("No recent customer insights.");
      return;
    }
    click("Reload insight");
    await screen.findByText("Newly confirmed version");
    click("Archive insight");
    click("Confirm archive");
    await screen.findByText("Insight archived.");
    expect(
      JSON.parse(h.request.mock.calls.find(([, i]) => i?.method)?.[1].body),
    ).toEqual({
      action: "archive",
      expectedVersion: 5,
    });
  },
);

it("clears an uncertain edit if the original citation it replaced is redacted", async () => {
  const normal = implementation();
  const replacement = {
    ...evidence,
    id: "33333333-3333-4333-8333-333333333333",
    excerpt: "Replacement source",
  };
  h.transport.mockImplementation(async (path, init) => {
    if (init?.method) throw Error("Uncertain replacement");
    if (path.endsWith("/evidence")) return [evidence, replacement];
    return normal(path, init);
  });
  const view = render(<ManualInsightsClient />);
  await screen.findByText("Saved insight");
  click("Open insight");
  await screen.findByText("Private insight body");
  click("Edit insight");
  fireEvent.click(await screen.findByLabelText(/Customer observation/));
  fireEvent.click(screen.getByLabelText(/Replacement source/));
  click("Save insight");
  await screen.findByText("Uncertain replacement");
  expect(
    JSON.parse(h.request.mock.calls.find(([, i]) => i?.method)?.[1].body)
      .sources,
  ).toEqual([{ evidenceId: replacement.id, revision: 3 }]);
  view.rerender(
    <ManualInsightsClient
      evidenceGeneration={1}
      redactedEvidenceId={evidence.id}
    />,
  );
  await screen.findByText("Saved insight");
  expect(
    screen.queryByRole("button", { name: "Retry exact command" }),
  ).toBeNull();
  expect(screen.queryByDisplayValue("Private insight body")).toBeNull();
});
it("blocks competing detail actions until a refresh settles", async () => {
  const normal = implementation();
  let finish!: () => void;
  const view = render(<ManualInsightsClient />);
  await screen.findByText("Saved insight");
  click("Open insight");
  await screen.findByText("Private insight body");
  h.transport.mockImplementation((path, init) =>
    path.endsWith("/insights")
      ? new Promise((resolve) => {
          finish = () => resolve([insight]);
        })
      : normal(path, init),
  );
  click("Refresh insights");
  await screen.findByText("Loading insights…");
  expect(screen.getByRole("button", { name: "Reload insight" })).toHaveProperty(
    "disabled",
    true,
  );
  expect(screen.queryByRole("button", { name: "Archive insight" })).toBeNull();
  click("Reload insight");
  await act(async () => finish());
  await screen.findByRole("button", { name: "Edit insight" });
  expect(screen.queryByText("Loading insights…")).toBeNull();
  expect(screen.getAllByText("Saved insight")).toHaveLength(2);
  view.unmount();
});

it("keeps an in-flight open alive through a same-scope provider rerender", async () => {
  const normal = implementation();
  let finish!: () => void;
  h.transport.mockImplementation((path, init) =>
    path.endsWith(`/insights/${insight.id}`)
      ? new Promise((resolve) => {
          finish = () => resolve(insight);
        })
      : normal(path, init),
  );
  const view = render(<ManualInsightsClient />);
  await screen.findByText("Saved insight");
  click("Open insight");
  h.workspace = { ...h.workspace, current: () => h.workspace };
  view.rerender(<ManualInsightsClient />);
  await act(async () => finish());
  await screen.findByText("Private insight body");
  expect(screen.getByRole("button", { name: "Edit insight" })).toHaveProperty(
    "disabled",
    false,
  );
});
it("holds retry until exact source checks settle after an evidence change", async () => {
  const normal = implementation();
  let removed = false;
  let finish!: () => void;
  h.transport.mockImplementation((path, init) => {
    if (init?.method) return Promise.reject(Error("Unknown edit"));
    if (removed && path.endsWith(`/evidence/${evidence.id}`))
      return new Promise((_, reject) => {
        finish = () => reject(new ApiError("NOT_FOUND", "Removed", 404));
      });
    return normal(path, init);
  });
  const view = render(<ManualInsightsClient />);
  await screen.findByText("Saved insight");
  click("Open insight");
  await screen.findByText("Private insight body");
  click("Edit insight");
  await screen.findByLabelText("Insight body");
  click("Save insight");
  await screen.findByText("Unknown edit");
  removed = true;
  view.rerender(<ManualInsightsClient evidenceGeneration={1} />);
  await waitFor(() => expect(finish).toBeTruthy());
  expect(
    screen.getByRole("button", { name: "Retry exact command" }),
  ).toHaveProperty("disabled", true);
  click("Retry exact command");
  await act(async () => finish());
  expect(h.request.mock.calls.filter(([, init]) => init?.method)).toHaveLength(
    1,
  );
  expect(
    screen.queryByRole("button", { name: "Retry exact command" }),
  ).toBeNull();
});

it("keeps the current refresh in charge while waiting for a draft's exact sources", async () => {
  const normal = implementation();
  let finish!: () => void;
  render(<ManualInsightsClient />);
  await screen.findByText("Saved insight");
  click("Open insight");
  await screen.findByText("Private insight body");
  click("Edit insight");
  fireEvent.change(await screen.findByLabelText("Insight body"), {
    target: { value: "Still editable after recheck" },
  });
  h.transport.mockImplementation((path, init) =>
    path.endsWith(`/evidence/${evidence.id}`)
      ? new Promise((resolve) => {
          finish = () => resolve(evidence);
        })
      : normal(path, init),
  );
  click("Refresh insights");
  await waitFor(() => expect(finish).toBeTruthy());
  expect(
    screen.getByRole("button", { name: "Recheck draft sources" }),
  ).toHaveProperty("disabled", true);
  click("Recheck draft sources");
  await act(async () => finish());
  expect(screen.queryByText("Loading insights…")).toBeNull();
  await screen.findByDisplayValue("Still editable after recheck");
  click("Save insight");
  await screen.findByText("Insight saved.");
});

const trendEvidence = {
  ...evidence,
  kind: "trend_source",
  excerpt: "Exact trend observation",
  sourceClass: "manual_observation",
  version: 3,
  windowStart: "2026-01-01T00:00:00Z",
  windowEnd: "2026-01-07T00:00:00Z",
  limitations: "Owner interpretation only",
};
const trendInsight = {
  ...insight,
  kind: "trend",
  title: "Saved manual hypothesis",
  windowStart: "2026-01-01T00:00:00Z",
  windowEnd: "2026-01-07T00:00:00Z",
  limitations: "Owner interpretation only",
  method: "Owner notes",
  sampleCount: 5,
};
function trendTransport() {
  h.manualTrends = true;
  h.transport.mockImplementation(async (path, init) => {
    if (path.endsWith("/capabilities"))
      return { research: { privacy: h.privacy, manualTrends: h.manualTrends } };
    if (init?.method) return trendInsight;
    if (path.endsWith(`/insights/${insight.id}`)) return trendInsight;
    if (path.endsWith("/insights")) return [trendInsight];
    if (path.endsWith(`/evidence/${evidence.id}`)) return trendEvidence;
    return [trendEvidence];
  });
}
function fillInsightTrend() {
  fireEvent.change(screen.getByLabelText("Window start (UTC)"), {
    target: { value: trendInsight.windowStart },
  });
  fireEvent.change(screen.getByLabelText("Window end (UTC)"), {
    target: { value: trendInsight.windowEnd },
  });
  fireEvent.change(screen.getByLabelText("Limitations"), {
    target: { value: trendInsight.limitations },
  });
}
it("creates a private trend hypothesis with explicit metadata and exact cited heads", async () => {
  trendTransport();
  render(<ManualInsightsClient />);
  fireEvent.click(
    await screen.findByRole("button", { name: "Trend insights" }),
  );
  fireEvent.click(
    await screen.findByRole("button", { name: "Add trend insight" }),
  );
  await screen.findByLabelText(/Exact trend observation/);
  fireEvent.change(screen.getByLabelText("Insight title"), {
    target: { value: "New manual hypothesis" },
  });
  fireEvent.change(screen.getByLabelText("Insight body"), {
    target: { value: "Unverified owner interpretation" },
  });
  fillInsightTrend();
  fireEvent.change(screen.getByLabelText("Method (optional)"), {
    target: { value: "Reviewed notes" },
  });
  fireEvent.change(screen.getByLabelText("Sample count (optional)"), {
    target: { value: "5" },
  });
  fireEvent.click(screen.getByLabelText(/Exact trend observation/));
  expect(
    screen.getByRole("button", { name: "Customer insights" }),
  ).toHaveProperty("disabled", true);
  click("Save insight");
  await screen.findByText("Insight saved.");
  const sent = h.request.mock.calls.find(([, init]) => init?.method === "POST");
  expect(JSON.parse(sent?.[1].body)).toEqual({
    kind: "trend",
    title: "New manual hypothesis",
    body: "Unverified owner interpretation",
    sources: [{ evidenceId: evidence.id, revision: 3 }],
    windowStart: trendInsight.windowStart,
    windowEnd: trendInsight.windowEnd,
    limitations: trendInsight.limitations,
    method: "Reviewed notes",
    sampleCount: 5,
  });
});
it("reviews saved trend metadata and protects exact source reselection during an edit", async () => {
  trendTransport();
  render(<ManualInsightsClient />);
  fireEvent.click(
    await screen.findByRole("button", { name: "Trend insights" }),
  );
  await screen.findByText(trendInsight.title);
  click("Open insight");
  await screen.findByRole("button", { name: "Accept insight" });
  expect(screen.getByText(trendInsight.limitations)).toBeTruthy();
  click("Edit insight");
  await screen.findByLabelText("Limitations");
  expect(screen.getByLabelText("Method (optional)")).toHaveProperty(
    "value",
    "Owner notes",
  );
  fireEvent.change(screen.getByLabelText("Limitations"), {
    target: { value: "Reviewed revised limitation" },
  });
  click("Save insight");
  await screen.findByText("Insight saved.");
  expect(
    JSON.parse(
      h.request.mock.calls.find(([, init]) => init?.method === "PATCH")?.[1]
        .body,
    ),
  ).toMatchObject({
    action: "edit",
    expectedVersion: 4,
    limitations: "Reviewed revised limitation",
    sources: [{ evidenceId: evidence.id, revision: 3 }],
  });
});
it("keeps trend contract absence closed while preserving ordinary customer authoring", async () => {
  h.transport.mockImplementation(async (path, init) => {
    if (path.endsWith("/capabilities")) return { research: { privacy: true } };
    if (path.endsWith("/insights")) return [insight, trendInsight];
    if (init?.method) return insight;
    return [evidence];
  });
  render(<ManualInsightsClient />);
  await screen.findByText(insight.title);
  expect(screen.queryByText(trendInsight.title)).toBeNull();
  expect(screen.queryByRole("button", { name: "Trend insights" })).toBeNull();
  click("Add customer insight");
  await screen.findByLabelText("Insight title");
  expect(screen.queryByLabelText("Window start (UTC)")).toBeNull();
});

it("hides dirty trend metadata during evidence work and requires explicit corrected-source reselection", async () => {
  trendTransport();
  const original = h.transport.getMockImplementation();
  if (!original) throw Error("Missing controlled request");
  let revision = 3;
  h.transport.mockImplementation((path, init) =>
    path.endsWith(`/evidence/${evidence.id}`)
      ? Promise.resolve({ ...trendEvidence, current_revision: revision })
      : original(path, init),
  );
  const view = render(<ManualInsightsClient />);
  fireEvent.click(
    await screen.findByRole("button", { name: "Trend insights" }),
  );
  await screen.findByText(trendInsight.title);
  click("Open insight");
  fireEvent.click(await screen.findByRole("button", { name: "Edit insight" }));
  fireEvent.change(await screen.findByLabelText("Limitations"), {
    target: { value: "Dirty retained trend limitation" },
  });
  click("Close insight");
  await screen.findByRole("region", { name: "Review trend insight dismissal" });
  click("Keep editing trend insight");
  view.rerender(
    <ManualInsightsClient evidenceGeneration={1} evidencePending />,
  );
  expect(
    screen.queryByDisplayValue("Dirty retained trend limitation"),
  ).toBeNull();
  revision = 4;
  view.rerender(<ManualInsightsClient evidenceGeneration={2} />);
  await screen.findByDisplayValue("Dirty retained trend limitation");
  expect(screen.getByRole("button", { name: "Save insight" })).toHaveProperty(
    "disabled",
    true,
  );
  fireEvent.click(screen.getByLabelText(/Exact trend observation.*Revision 4/));
  click("Save insight");
  await screen.findByText("Insight saved.");
  expect(
    JSON.parse(
      h.request.mock.calls.find(([, init]) => init?.method === "PATCH")?.[1]
        .body,
    ),
  ).toMatchObject({
    limitations: "Dirty retained trend limitation",
    sources: [{ evidenceId: evidence.id, revision: 4 }],
  });
});
it("does not expose a trend detail through a customer ID or accept incomplete trend metadata", async () => {
  trendTransport();
  const original = h.transport.getMockImplementation();
  if (!original) throw Error("Missing controlled request");
  h.transport.mockImplementation((path, init) =>
    path.endsWith(`/insights/${insight.id}`)
      ? Promise.resolve({
          ...trendInsight,
          windowStart: null,
          windowEnd: null,
          limitations: null,
        })
      : original(path, init),
  );
  render(<ManualInsightsClient />);
  fireEvent.click(
    await screen.findByRole("button", { name: "Trend insights" }),
  );
  await screen.findByText(trendInsight.title);
  click("Open insight");
  await screen.findByRole("button", { name: "Accept insight" });
  expect(screen.getByRole("button", { name: "Accept insight" })).toHaveProperty(
    "disabled",
    true,
  );
  expect(h.request.mock.calls.some(([, init]) => init?.method)).toBe(false);
});

it("keeps an uncertain trend command exact through refresh without dropping its metadata", async () => {
  trendTransport();
  const original = h.transport.getMockImplementation();
  if (!original) throw Error("Missing controlled request");
  let writes = 0;
  h.transport.mockImplementation((path, init) =>
    init?.method === "POST"
      ? ++writes === 1
        ? Promise.reject(Error("Lost trend insight reply"))
        : Promise.resolve(trendInsight)
      : original(path, init),
  );
  render(<ManualInsightsClient />);
  fireEvent.click(
    await screen.findByRole("button", { name: "Trend insights" }),
  );
  fireEvent.click(
    await screen.findByRole("button", { name: "Add trend insight" }),
  );
  await screen.findByLabelText(/Exact trend observation/);
  fireEvent.change(screen.getByLabelText("Insight title"), {
    target: { value: "Uncertain manual hypothesis" },
  });
  fireEvent.change(screen.getByLabelText("Insight body"), {
    target: { value: "Retain original owner text" },
  });
  fillInsightTrend();
  fireEvent.click(screen.getByLabelText(/Exact trend observation/));
  click("Save insight");
  await screen.findByText("Lost trend insight reply");
  const first = h.request.mock.calls.find(
    ([, init]) => init?.method === "POST",
  );
  click("Refresh insights");
  await waitFor(() =>
    expect(
      screen.getByRole("button", { name: "Retry exact command" }),
    ).toHaveProperty("disabled", false),
  );
  click("Retry exact command");
  await screen.findByText("Insight saved.");
  expect(
    h.request.mock.calls.filter(([, init]) => init?.method === "POST")[1],
  ).toEqual(first);
});
it("suspends private trend metadata on missing support and resumes it without a false erasure notification", async () => {
  trendTransport();
  const onRedacted = vi.fn();
  render(<ManualInsightsClient onRedacted={onRedacted} />);
  fireEvent.click(
    await screen.findByRole("button", { name: "Trend insights" }),
  );
  await screen.findByText(trendInsight.title);
  click("Open insight");
  fireEvent.click(await screen.findByRole("button", { name: "Edit insight" }));
  fireEvent.change(await screen.findByLabelText("Limitations"), {
    target: { value: "Retained during support outage" },
  });
  h.manualTrends = false;
  click("Refresh insights");
  await waitFor(() =>
    expect(screen.queryByText("Loading insights…")).toBeNull(),
  );
  expect(
    screen.queryByDisplayValue("Retained during support outage"),
  ).toBeNull();
  expect(onRedacted).not.toHaveBeenCalled();
  expect(h.request.mock.calls.some(([, init]) => init?.method)).toBe(false);
  h.manualTrends = true;
  click("Refresh insights");
  await screen.findByDisplayValue("Retained during support outage");
  expect(onRedacted).not.toHaveBeenCalled();
});
it("reads and archives supported private trends while privacy authoring is unavailable", async () => {
  trendTransport();
  h.privacy = false;
  const original = h.transport.getMockImplementation();
  if (!original) throw Error("Missing controlled request");
  let archived = false;
  h.transport.mockImplementation((path, init) => {
    if (init?.method === "PATCH") {
      archived = true;
      return Promise.resolve({ id: insight.id, archived: true, version: 5 });
    }
    if (path.endsWith("/insights") && archived) return Promise.resolve([]);
    return original(path, init);
  });
  render(<ManualInsightsClient />);
  fireEvent.click(
    await screen.findByRole("button", { name: "Trend insights" }),
  );
  await screen.findByText(trendInsight.title);
  click("Open insight");
  await screen.findByText(trendInsight.limitations);
  expect(
    screen.queryByRole("button", { name: "Add trend insight" }),
  ).toBeNull();
  expect(screen.queryByRole("button", { name: "Edit insight" })).toBeNull();
  expect(screen.queryByRole("button", { name: "Accept insight" })).toBeNull();
  click("Archive insight");
  click("Confirm archive");
  await screen.findByText("Insight archived.");
  expect(h.request.mock.calls.filter(([, init]) => init?.method)).toHaveLength(
    1,
  );
  expect(
    JSON.parse(h.request.mock.calls.find(([, init]) => init?.method)?.[1].body),
  ).toEqual({ action: "archive", expectedVersion: 4 });
});
it("shows and retains enriched customer details and sends explicit nulls for deliberately cleared fields", async () => {
  trendTransport();
  const enriched = { ...trendInsight, kind: "customer", title: insight.title };
  const original = h.transport.getMockImplementation();
  if (!original) throw Error("Missing controlled request");
  h.transport.mockImplementation((path, init) =>
    path.endsWith(`/insights/${insight.id}`)
      ? Promise.resolve(enriched)
      : path.endsWith("/insights") && !init?.method
        ? Promise.resolve([enriched])
        : original(path, init),
  );
  render(<ManualInsightsClient />);
  await screen.findByText(insight.title);
  click("Open insight");
  fireEvent.click(await screen.findByRole("button", { name: "Edit insight" }));
  await screen.findByLabelText("Limitations");
  expect(screen.getByLabelText("Window start (UTC)")).toHaveProperty(
    "value",
    enriched.windowStart,
  );
  expect(screen.getByLabelText("Method (optional)")).toHaveProperty(
    "value",
    enriched.method,
  );
  expect(screen.getByLabelText("Sample count (optional)")).toHaveProperty(
    "value",
    "5",
  );
  for (const name of [
    "Window start (UTC)",
    "Window end (UTC)",
    "Limitations",
    "Method (optional)",
    "Sample count (optional)",
  ])
    fireEvent.change(screen.getByLabelText(name), { target: { value: "" } });
  expect(screen.getByLabelText("Limitations")).toHaveProperty("value", "");
  h.manualTrends = false;
  click("Refresh insights");
  await screen.findByText(
    /This saved customer record contains observation details/,
  );
  expect(screen.queryByRole("button", { name: "Save insight" })).toBeNull();
  expect(h.request.mock.calls.some(([, init]) => init?.method)).toBe(false);
  h.manualTrends = true;
  click("Refresh insights");
  await screen.findByLabelText("Limitations");
  expect(screen.getByLabelText("Limitations")).toHaveProperty("value", "");
  click("Save insight");
  await screen.findByText("Insight saved.");
  const body = JSON.parse(
    h.request.mock.calls.find(([, init]) => init?.method === "PATCH")?.[1].body,
  );
  expect(body).toMatchObject({
    action: "edit",
    expectedVersion: 4,
    windowStart: null,
    windowEnd: null,
    limitations: null,
    method: null,
    sampleCount: null,
  });
});

it("keeps enriched customer edits unavailable without support and requires a method for their sample", async () => {
  const enriched = { ...trendInsight, kind: "customer", title: insight.title };
  h.manualTrends = false;
  h.transport.mockImplementation(async (path, init) => {
    if (path.endsWith("/capabilities"))
      return { research: { privacy: true, manualTrends: h.manualTrends } };
    if (path.endsWith("/insights")) return [enriched];
    if (path.endsWith(`/insights/${insight.id}`)) return enriched;
    if (init?.method) return enriched;
    if (path.endsWith(`/evidence/${evidence.id}`)) return evidence;
    return [evidence];
  });
  render(<ManualInsightsClient />);
  await screen.findByText(insight.title);
  click("Open insight");
  await screen.findByRole("button", { name: "Edit insight" });
  expect(screen.getByRole("button", { name: "Edit insight" })).toHaveProperty(
    "disabled",
    true,
  );
  expect(screen.getByText(enriched.limitations)).toBeTruthy();
  expect(h.request.mock.calls.some(([, init]) => init?.method)).toBe(false);
  h.manualTrends = true;
  click("Refresh insights");
  await waitFor(() =>
    expect(screen.getByRole("button", { name: "Edit insight" })).toHaveProperty(
      "disabled",
      false,
    ),
  );
  click("Edit insight");
  fireEvent.change(await screen.findByLabelText("Method (optional)"), {
    target: { value: "" },
  });
  click("Save insight");
  await screen.findByText(/Supply a method/);
  expect(screen.getByLabelText("Sample count (optional)")).toHaveProperty(
    "value",
    "5",
  );
  expect(h.request.mock.calls.some(([, init]) => init?.method)).toBe(false);
  fireEvent.change(screen.getByLabelText("Method (optional)"), {
    target: { value: "Explicitly supplied owner method" },
  });
  click("Save insight");
  await screen.findByText("Insight saved.");
  expect(
    JSON.parse(h.request.mock.calls.find(([, init]) => init?.method)?.[1].body),
  ).toMatchObject({
    sampleCount: 5,
    method: "Explicitly supplied owner method",
    windowStart: enriched.windowStart,
    windowEnd: enriched.windowEnd,
    limitations: enriched.limitations,
  });
});

it.each([false, true])(
  "keeps loaded insights and readiness when reselecting the current history (trend=%s)",
  async (trends) => {
    h.manualTrends = true;
    const original = h.transport.getMockImplementation();
    if (!original) throw Error("Missing controlled transport");
    h.transport.mockImplementation((path, init) =>
      path.endsWith("/insights") && !init?.method
        ? Promise.resolve([insight, trendInsight])
        : original(path, init),
    );
    render(<ManualInsightsClient />);
    await screen.findByText(insight.title);
    if (trends) {
      click("Trend insights");
      await screen.findByText(trendInsight.title);
    }
    const reads = h.request.mock.calls.length;
    click(trends ? "Trend insights" : "Customer insights");
    await act(async () => {});
    expect(
      screen.getByText(trends ? trendInsight.title : insight.title),
    ).toBeTruthy();
    expect(
      screen.getByRole("button", {
        name: trends ? "Add trend insight" : "Add customer insight",
      }),
    ).toBeTruthy();
    expect(h.request).toHaveBeenCalledTimes(reads);
  },
);

it.each(["method", "sampleCount"])(
  "asks before dismissing an enriched customer insight with unsaved %s",
  async (field) => {
    h.manualTrends = true;
    const enriched = { ...trendInsight, kind: "customer" };
    const original = h.transport.getMockImplementation();
    if (!original) throw Error("Missing controlled transport");
    h.transport.mockImplementation((path, init) =>
      path.includes("/insights") && !init?.method
        ? Promise.resolve(path.endsWith("/insights") ? [enriched] : enriched)
        : original(path, init),
    );
    render(<ManualInsightsClient />);
    await screen.findByText(enriched.title);
    click("Open insight");
    await screen.findByText(enriched.body);
    click("Edit insight");
    const label =
      field === "method" ? "Method (optional)" : "Sample count (optional)";
    await screen.findByLabelText(label);
    fireEvent.change(screen.getByLabelText(label), {
      target: { value: field === "method" ? "Unsaved customer method" : "9" },
    });
    click("Close insight");
    expect(screen.getByLabelText(label)).toHaveProperty(
      "value",
      field === "method" ? "Unsaved customer method" : "9",
    );
    click("Keep editing customer insight");
    expect(screen.getByLabelText(label)).toHaveProperty(
      "value",
      field === "method" ? "Unsaved customer method" : "9",
    );
  },
);

it.each(["absent", "lost", "lost-retry", "plain", "supported"])(
  "bounds customer acceptance on exact cited trend support: %s",
  async (mode) => {
    const mixed = {
      ...insight,
      sources: [
        {
          evidence_id: trendEvidence.id,
          revision: trendEvidence.current_revision,
        },
      ],
    };
    const current = mode === "plain" ? insight : mixed;
    h.manualTrends = mode !== "absent" && mode !== "plain";
    let writes = 0;
    h.transport.mockImplementation(async (path, init) => {
      if (path.endsWith("/capabilities"))
        return {
          research: { privacy: h.privacy, manualTrends: h.manualTrends },
        };
      if (init?.method) {
        writes += 1;
        if (mode === "lost-retry" && writes === 1)
          throw Error("Unknown acceptance outcome");
        return { ...current, status: "accepted", version: 5 };
      }
      if (path.endsWith(`/insights/${insight.id}`)) return current;
      if (path.endsWith("/insights")) return [current];
      if (path.endsWith(`/evidence/${evidence.id}`))
        return mode === "plain" ? evidence : trendEvidence;
      return [evidence, trendEvidence];
    });
    render(<ManualInsightsClient />);
    await screen.findByText(insight.title);
    click("Open insight");
    await screen.findByText(insight.body);
    if (mode === "lost-retry") {
      click("Accept insight");
      click("Confirm acceptance");
      await screen.findByText("Unknown acceptance outcome");
    }
    if (mode.startsWith("lost")) {
      h.manualTrends = false;
      click("Refresh insights");
      await waitFor(() =>
        expect(screen.queryByText("Loading insights…")).toBeNull(),
      );
    }
    const label =
      mode === "lost-retry" ? "Retry exact command" : "Accept insight";
    if (["plain", "supported"].includes(mode)) {
      click(label);
      click("Confirm acceptance");
      await screen.findByText("Insight accepted.");
    } else {
      expect(screen.getByRole("button", { name: label })).toHaveProperty(
        "disabled",
        true,
      );
      click(label);
    }
    expect(writes).toBe(
      ["supported", "plain", "lost-retry"].includes(mode) ? 1 : 0,
    );
  },
);

it("suspends a customer edit citing a trend and preserves its exact pending command across support loss", async () => {
  h.manualTrends = true;
  const mixed = {
    ...insight,
    sources: [{ evidence_id: trendEvidence.id, revision: 3 }],
  };
  let attempts = 0;
  h.transport.mockImplementation(async (path, init) => {
    if (path.endsWith("/capabilities"))
      return { research: { privacy: true, manualTrends: h.manualTrends } };
    if (init?.method) {
      attempts += 1;
      throw Error("Unknown edit outcome");
    }
    if (path.includes("/insights"))
      return path.endsWith("/insights") ? [mixed] : mixed;
    return path.endsWith("/evidence") ? [trendEvidence] : trendEvidence;
  });
  render(<ManualInsightsClient />);
  await screen.findByText(insight.title);
  click("Open insight");
  await screen.findByText(insight.body);
  click("Edit insight");
  fireEvent.change(await screen.findByLabelText("Insight body"), {
    target: { value: "Retained mixed-source edit" },
  });
  click("Save insight");
  await screen.findByText("Unknown edit outcome");
  const command = h.request.mock.calls.find(
    ([, init]) => init?.method === "PATCH",
  );
  expect(JSON.parse(command?.[1].body)).not.toHaveProperty("windowStart");
  h.manualTrends = false;
  click("Refresh insights");
  await waitFor(() =>
    expect(screen.queryByText("Loading insights…")).toBeNull(),
  );
  expect(screen.queryByDisplayValue("Retained mixed-source edit")).toBeNull();
  expect(
    screen.getByRole("button", { name: "Retry exact command" }),
  ).toHaveProperty("disabled", true);
  click("Retry exact command");
  expect(attempts).toBe(1);
  h.manualTrends = true;
  click("Refresh insights");
  await waitFor(() =>
    expect(
      screen.getByRole("button", { name: "Retry exact command" }),
    ).toHaveProperty("disabled", false),
  );
  click("Retry exact command");
  await screen.findByText("Unknown edit outcome");
  const retries = h.request.mock.calls.filter(
    ([, init]) => init?.method === "PATCH",
  );
  expect(retries).toHaveLength(2);
  expect(retries[1]).toEqual(command);
});

it("preserves a new customer draft citing a trend while support is rechecked without adding trend metadata", async () => {
  h.manualTrends = true;
  const original = h.transport.getMockImplementation();
  if (!original) throw Error("Missing controlled transport");
  h.transport.mockImplementation((path, init) =>
    path.endsWith("/evidence")
      ? Promise.resolve([trendEvidence])
      : path.endsWith(`/evidence/${evidence.id}`)
        ? Promise.resolve(trendEvidence)
        : original(path, init),
  );
  render(<ManualInsightsClient />);
  await screen.findByText(insight.title);
  click("Add customer insight");
  fireEvent.change(await screen.findByLabelText("Insight title"), {
    target: { value: "Customer draft with trend source" },
  });
  fireEvent.change(screen.getByLabelText("Insight body"), {
    target: { value: "Unsaved source interpretation" },
  });
  fireEvent.click(screen.getByLabelText(/Exact trend observation/));
  h.manualTrends = false;
  click("Refresh insights");
  await waitFor(() =>
    expect(screen.queryByText("Loading insights…")).toBeNull(),
  );
  expect(
    screen.queryByDisplayValue("Unsaved source interpretation"),
  ).toBeNull();
  expect(h.request.mock.calls.some(([, init]) => init?.method)).toBe(false);
  h.manualTrends = true;
  click("Refresh insights");
  await screen.findByDisplayValue("Unsaved source interpretation");
  click("Save insight");
  await screen.findByText("Insight saved.");
  const command = h.request.mock.calls.find(
    ([, init]) => init?.method === "POST",
  );
  expect(JSON.parse(command?.[1].body)).toEqual({
    kind: "customer",
    title: "Customer draft with trend source",
    body: "Unsaved source interpretation",
    sources: [{ evidenceId: evidence.id, revision: 3 }],
  });
});

it("allows exact archive recovery for a customer citing a trend after capability failure", async () => {
  h.manualTrends = true;
  const mixed = {
    ...insight,
    sources: [{ evidence_id: trendEvidence.id, revision: 3 }],
  };
  let attempts = 0;
  let unavailable = false;
  h.transport.mockImplementation(async (path, init) => {
    if (path.endsWith("/capabilities")) {
      if (unavailable) throw Error("Capability unavailable");
      return { research: { privacy: true, manualTrends: true } };
    }
    if (init?.method) {
      if (++attempts === 1) throw Error("Unknown archive outcome");
      return { ...mixed, status: "archived" };
    }
    if (path.includes("/insights"))
      return path.endsWith("/insights") ? [mixed] : mixed;
    return path.endsWith("/evidence") ? [trendEvidence] : trendEvidence;
  });
  render(<ManualInsightsClient />);
  await screen.findByText(insight.title);
  click("Open insight");
  await screen.findByText(insight.body);
  click("Archive insight");
  click("Confirm archive");
  await screen.findByText("Unknown archive outcome");
  unavailable = true;
  click("Refresh insights");
  await waitFor(() =>
    expect(screen.queryByText("Loading insights…")).toBeNull(),
  );
  expect(
    screen.getByRole("button", { name: "Retry exact command" }),
  ).toHaveProperty("disabled", false);
  click("Retry exact command");
  await screen.findByText("Insight archived.");
  const commands = h.request.mock.calls.filter(
    ([, init]) => init?.method === "PATCH",
  );
  expect(commands).toHaveLength(2);
  expect(commands[1]).toEqual(commands[0]);
});

it("keeps expired insight management content-free and archive independent of privacy", async () => {
  h.privacy = false;
  const due = {
    ...insight,
    expired: true,
    title: "Expired insight",
    body: "",
    sources: [],
  };
  h.transport.mockImplementation(async (path, init) =>
    path.endsWith("/capabilities")
      ? { research: { privacy: false } }
      : init?.method
        ? { id: insight.id, archived: true, version: 5 }
        : path.endsWith(`/insights/${insight.id}`)
          ? due
          : path.endsWith("/insights")
            ? [due]
            : [],
  );
  render(<ManualInsightsClient />);
  await screen.findByText("Expired insight");
  click("Open insight");
  await screen.findByText(
    "Insight retention expired. Content is unavailable. Archiving remains available.",
  );
  expect(screen.queryByRole("button", { name: "Edit insight" })).toBeNull();
  expect(screen.queryByRole("button", { name: "Accept insight" })).toBeNull();
  click("Archive insight");
  click("Confirm archive");
  await screen.findByText("Insight archived.");
  expect(
    JSON.parse(h.request.mock.calls.find(([, init]) => init?.method)?.[1].body),
  ).toEqual({ action: "archive", expectedVersion: 4 });
});
it("excludes expired evidence from new citation selections", async () => {
  const normal = implementation();
  h.transport.mockImplementation((path, init) =>
    path.endsWith("/evidence")
      ? Promise.resolve([{ ...evidence, excerpt: "", expired: true }])
      : normal(path, init),
  );
  render(<ManualInsightsClient />);
  await screen.findByText("Saved insight");
  click("Add customer insight");
  await screen.findByLabelText("Insight title");
  expect(screen.queryByRole("checkbox")).toBeNull();
  expect(screen.getByRole("button", { name: "Save insight" })).toHaveProperty(
    "disabled",
    true,
  );
});
it("clears previously readable detail and editor when same-version history becomes expired", async () => {
  const normal = implementation();
  let due = false;
  h.transport.mockImplementation((path, init) =>
    !init?.method && path.endsWith("/insights")
      ? Promise.resolve([
          {
            ...insight,
            ...(due
              ? {
                  expired: true,
                  title: "Expired insight",
                  body: "",
                  sources: [],
                }
              : {}),
          },
        ])
      : normal(path, init),
  );
  render(<ManualInsightsClient />);
  await screen.findByText("Saved insight");
  click("Open insight");
  await screen.findByText("Private insight body");
  due = true;
  click("Refresh insights");
  await screen.findByText("Expired insight");
  expect(screen.queryByText("Private insight body")).toBeNull();
  expect(screen.queryByRole("button", { name: "Accept insight" })).toBeNull();
});
it("treats expired exact citation as authoritative and clears earlier detail instead of recent fallback", async () => {
  const normal = implementation();
  let due = false;
  h.transport.mockImplementation((path, init) =>
    !init?.method && path.endsWith(`/evidence/${evidence.id}`) && due
      ? Promise.resolve({ ...evidence, excerpt: "", expired: true })
      : normal(path, init),
  );
  render(<ManualInsightsClient />);
  await screen.findByText("Saved insight");
  click("Open insight");
  await screen.findByText("Private insight body");
  due = true;
  click("Edit insight");
  await screen.findByRole("alert");
  expect(screen.queryByText("Private insight body")).toBeNull();
  expect(screen.queryByLabelText("Insight body")).toBeNull();
  expect(h.request.mock.calls.some(([, init]) => init?.method)).toBe(false);
});

it("retains exact uncertain acceptance after expiry while clearing visible content and reconciling only the original key", async () => {
  const normal = implementation();
  let due = false;
  let writes = 0;
  h.transport.mockImplementation(async (path, init) => {
    if (init?.method) {
      writes++;
      if (writes === 1) throw Error("Reply lost");
      return {
        ...insight,
        expired: true,
        title: "Expired insight",
        body: "",
        sources: [],
      };
    }
    if (due && path.endsWith("/insights"))
      return [
        {
          ...insight,
          expired: true,
          title: "Expired insight",
          body: "",
          sources: [],
        },
      ];
    return normal(path, init);
  });
  render(<ManualInsightsClient />);
  await screen.findByText("Saved insight");
  click("Open insight");
  await screen.findByText("Private insight body");
  click("Accept insight");
  click("Confirm acceptance");
  await screen.findByRole("button", { name: "Retry exact command" });
  const first = h.request.mock.calls.find(([, init]) => init?.method)?.[1];
  due = true;
  click("Refresh insights");
  await screen.findByText("Expired insight");
  expect(screen.queryByText("Private insight body")).toBeNull();
  click("Retry exact command");
  await screen.findByText(
    /Earlier insight command recorded. Content retention has expired/,
  );
  const commands = h.request.mock.calls.filter(([, init]) => init?.method);
  expect(commands).toHaveLength(2);
  expect(commands[1][1].body).toBe(first.body);
  expect(commands[1][1].headers).toEqual(first.headers);
  expect(screen.queryByText("Insight accepted.")).toBeNull();
});

it("clears a definitive expired acceptance refusal while retaining the management identity", async () => {
  const normal = implementation();
  h.transport.mockImplementation((path, init) =>
    init?.method
      ? Promise.reject(
          new ApiError("CONFLICT", "Content expired", 409, {
            content: "expired",
          }),
        )
      : normal(path, init),
  );
  render(<ManualInsightsClient />);
  await screen.findByText("Saved insight");
  click("Open insight");
  await screen.findByText("Private insight body");
  click("Accept insight");
  click("Confirm acceptance");
  await screen.findByText(/Content retention expired. Refresh insights/);
  expect(screen.queryByText("Private insight body")).toBeNull();
  expect(
    screen.queryByRole("button", { name: "Retry exact command" }),
  ).toBeNull();
  expect(screen.queryByRole("button", { name: "Accept insight" })).toBeNull();
});

it("keeps ambiguous 503 recovery even if an unusable error includes an expiry-looking field", async () => {
  const normal = implementation();
  h.transport.mockImplementation((path, init) =>
    init?.method
      ? Promise.reject(
          new ApiError("PROVIDER_UNAVAILABLE", "Unavailable reply", 503, {
            content: "expired",
          }),
        )
      : normal(path, init),
  );
  render(<ManualInsightsClient />);
  await screen.findByText("Saved insight");
  click("Open insight");
  await screen.findByText("Private insight body");
  click("Accept insight");
  click("Confirm acceptance");
  await screen.findByRole("button", { name: "Retry exact command" });
  expect(
    screen.queryByText(/Content retention expired. Refresh insights/),
  ).toBeNull();
});

it("opens an older customer selection through bounded history and fetches its exact current detail", async () => {
  h.rawHistory = true;
  const old = {
    ...insight,
    id: "33333333-3333-4333-8333-333333333333",
    title: "Older interpretation",
    version: 1,
  };
  const normal = implementation();
  h.transport.mockImplementation((path, init) => {
    if (path.includes("/insights?view=customer"))
      return Promise.resolve(
        path.includes("cursor=")
          ? { items: [old], nextCursor: null }
          : { items: [insight], nextCursor: "opaque-cursor" },
      );
    if (path.endsWith(`/insights/${old.id}`))
      return Promise.resolve({
        ...old,
        title: "Current older interpretation",
        version: 2,
      });
    return normal(path, init);
  });
  render(<ManualInsightsClient />);
  await screen.findByText("Saved insight");
  click("Load older insights");
  await screen.findByText("Older interpretation");
  fireEvent.click(screen.getAllByRole("button", { name: "Open insight" })[1]);
  expect(
    await screen.findAllByText("Current older interpretation"),
  ).toHaveLength(2);
  expect(screen.getAllByText(/draft · Version 2/)).toHaveLength(2);
  click("Archive insight");
  click("Confirm archive");
  await screen.findByText("Insight archived.");
  expect(
    JSON.parse(h.request.mock.calls.find(([, init]) => init?.method)?.[1].body),
  ).toEqual({ action: "archive", expectedVersion: 2 });
});

it.each(["success", "failure"])(
  "refresh supersedes a held older page's late %s and duplicate clicks issue one read",
  async (outcome) => {
    h.rawHistory = true;
    let finish!: (value: unknown) => void;
    let reject!: (error: Error) => void;
    let pages = 0;
    const normal = implementation();
    h.transport.mockImplementation((path, init) => {
      if (path.includes("/insights?")) {
        if (path.includes("cursor=")) {
          pages++;
          return new Promise((resolve, fail) => {
            finish = resolve;
            reject = fail;
          });
        }
        return Promise.resolve({ items: [insight], nextCursor: "cursor-one" });
      }
      return normal(path, init);
    });
    render(<ManualInsightsClient />);
    await screen.findByText("Saved insight");
    click("Load older insights");
    click("Loading older insights…");
    expect(pages).toBe(1);
    click("Refresh insights");
    await screen.findByRole("button", { name: "Load older insights" });
    await act(async () => {
      if (outcome === "success")
        finish({
          items: [
            {
              ...insight,
              id: "33333333-3333-4333-8333-333333333333",
              title: "Late historical secret",
            },
          ],
          nextCursor: null,
        });
      else reject(Error("Late page failure"));
    });
    expect(screen.queryByText("Late historical secret")).toBeNull();
    expect(screen.queryByText("Late page failure")).toBeNull();
    expect(h.request.mock.calls.some(([, init]) => init?.method)).toBe(false);
  },
);
it("retries one failed continuation with its exact cursor while retaining safe current rows", async () => {
  h.rawHistory = true;
  const normal = implementation();
  let reads = 0;
  h.transport.mockImplementation((path, init) => {
    if (path.includes("/insights?")) {
      if (path.includes("cursor=")) {
        if (++reads === 1)
          return Promise.reject(Error("Older page unavailable"));
        return Promise.resolve({
          items: [
            {
              ...insight,
              id: "33333333-3333-4333-8333-333333333333",
              title: "Recovered older insight",
            },
          ],
          nextCursor: null,
        });
      }
      return Promise.resolve({ items: [insight], nextCursor: "cursor-one" });
    }
    return normal(path, init);
  });
  render(<ManualInsightsClient />);
  await screen.findByText("Saved insight");
  click("Load older insights");
  await screen.findByRole("button", { name: "Retry older insights" });
  expect(screen.getByText("Saved insight")).toBeTruthy();
  click("Retry older insights");
  await screen.findByText("Recovered older insight");
  const calls = h.request.mock.calls.filter(([path]) =>
    path.includes("cursor="),
  );
  expect(calls).toHaveLength(2);
  expect(calls[0][0]).toBe(calls[1][0]);
});
it("does not expose a held customer continuation after deliberate trend switching", async () => {
  h.rawHistory = true;
  h.manualTrends = true;
  const normal = implementation();
  let finish!: (value: unknown) => void;
  h.transport.mockImplementation((path, init) => {
    if (path.includes("/insights?")) {
      if (path.includes("view=trend"))
        return Promise.resolve({
          items: [
            { ...insight, kind: "trend", title: "Current trend hypothesis" },
          ],
          nextCursor: null,
        });
      if (path.includes("cursor="))
        return new Promise((resolve) => {
          finish = resolve;
        });
      return Promise.resolve({ items: [insight], nextCursor: "cursor-one" });
    }
    return normal(path, init);
  });
  render(<ManualInsightsClient />);
  await screen.findByText("Saved insight");
  click("Load older insights");
  click("Trend insights");
  await screen.findByText("Current trend hypothesis");
  await act(async () =>
    finish({
      items: [{ ...insight, title: "Late customer secret" }],
      nextCursor: null,
    }),
  );
  expect(screen.queryByText("Late customer secret")).toBeNull();
});
it.each(["actor", "workspace", "role", "generation"])(
  "ignores old continuation results on a %s scope change",
  async (mode) => {
    h.rawHistory = true;
    const normal = implementation();
    let finish!: (value: unknown) => void;
    h.transport.mockImplementation((path, init) => {
      if (path.includes("/insights?"))
        return path.includes("cursor=")
          ? new Promise((resolve) => {
              finish = resolve;
            })
          : Promise.resolve({ items: [insight], nextCursor: "cursor-one" });
      return normal(path, init);
    });
    const view = render(<ManualInsightsClient />);
    await screen.findByText("Saved insight");
    click("Load older insights");
    h.workspace = {
      ...h.workspace,
      actor: mode === "actor" ? { id: "next" } : h.workspace.actor,
      selectedWorkspace: {
        ...h.workspace.selectedWorkspace,
        ...(mode === "workspace"
          ? { id: "next" }
          : mode === "role"
            ? { role: "member" }
            : {}),
      },
      generation: h.workspace.generation + (mode === "generation" ? 1 : 0),
    };
    view.rerender(<ManualInsightsClient />);
    await screen.findByText("Saved insight");
    await act(async () =>
      finish({
        items: [{ ...insight, title: "Other scope secret" }],
        nextCursor: null,
      }),
    );
    expect(screen.queryByText("Other scope secret")).toBeNull();
  },
);
it("offers a deliberate separate bounded read-only view only after verified missing history key", async () => {
  h.rawHistory = true;
  const normal = implementation();
  h.transport.mockImplementation((path, init) =>
    path.includes("/insights?")
      ? Promise.reject(
          new ApiError(
            "PROVIDER_UNAVAILABLE",
            "History signing unavailable",
            503,
            { history: "key_unavailable" },
          ),
        )
      : normal(path, init),
  );
  render(<ManualInsightsClient />);
  await screen.findByRole("button", { name: "Read recent insights" });
  expect(screen.queryByText("Saved insight")).toBeNull();
  expect(
    h.request.mock.calls.some(([path]) => path.endsWith("/insights")),
  ).toBe(false);
  click("Read recent insights");
  await screen.findByText("Saved insight");
  await screen.findByText(
    /Recent read-only view covers the latest 100 insights across both kinds/,
  );
  click("Open insight");
  await screen.findByText("Private insight body");
  expect(screen.queryByRole("button", { name: "Archive insight" })).toBeNull();
  expect(screen.queryByRole("button", { name: "Accept insight" })).toBeNull();
  expect(h.request.mock.calls.some(([, init]) => init?.method)).toBe(false);
  click("Return to insight history");
  await screen.findByRole("button", { name: "Read recent insights" });
});

it.each([403, 404, 503])(
  "does not offer recent fallback for an unverified or denied history read %s",
  async (status) => {
    h.rawHistory = true;
    const normal = implementation();
    h.transport.mockImplementation((path, init) =>
      path.includes("/insights?")
        ? Promise.reject(
            new ApiError(
              status === 503 ? "PROVIDER_UNAVAILABLE" : "FORBIDDEN",
              "Read unavailable",
              status,
            ),
          )
        : normal(path, init),
    );
    render(<ManualInsightsClient />);
    await screen.findByText("Read unavailable");
    expect(
      screen.queryByRole("button", { name: "Read recent insights" }),
    ).toBeNull();
    expect(
      h.request.mock.calls.some(([path]) => path.endsWith("/insights")),
    ).toBe(false);
    expect(h.request.mock.calls.some(([, init]) => init?.method)).toBe(false);
  },
);
it("keeps original uncertain acceptance across deliberate readonly recent and history switches", async () => {
  h.rawHistory = true;
  let missing = false,
    writes = 0,
    current = insight;
  const normal = implementation();
  h.transport.mockImplementation(async (path, init) => {
    if (init?.method) {
      if (++writes === 1) throw Error("Unknown original outcome");
      current = { ...insight, status: "accepted", version: 5 };
      return current;
    }
    if (path.includes("/insights?")) {
      if (missing)
        throw new ApiError("PROVIDER_UNAVAILABLE", "Signing unavailable", 503, {
          history: "key_unavailable",
        });
      return { items: [current], nextCursor: null };
    }
    if (path.endsWith("/insights")) return [current];
    return normal(path, init);
  });
  render(<ManualInsightsClient />);
  await screen.findByText("Saved insight");
  click("Open insight");
  await screen.findByText("Private insight body");
  click("Accept insight");
  click("Confirm acceptance");
  await screen.findByRole("button", { name: "Retry exact command" });
  const first = h.request.mock.calls.find(([, init]) => init?.method)?.[1];
  missing = true;
  click("Refresh insights");
  await screen.findByRole("button", { name: "Read recent insights" });
  click("Read recent insights");
  await screen.findByText(/Recent read-only view covers/);
  expect(writes).toBe(1);
  missing = false;
  click("Return to insight history");
  await waitFor(() =>
    expect(
      screen.getByRole("button", { name: "Retry exact command" }),
    ).toHaveProperty("disabled", false),
  );
  click("Retry exact command");
  await screen.findByText("Insight accepted.");
  const commands = h.request.mock.calls.filter(([, init]) => init?.method);
  expect(commands).toHaveLength(2);
  expect(commands[1][1].body).toBe(first.body);
  expect(commands[1][1].headers).toEqual(first.headers);
});
it("rejects a repeated continuation token without automatically reading again", async () => {
  h.rawHistory = true;
  const normal = implementation();
  h.transport.mockImplementation((path, init) =>
    path.includes("/insights?")
      ? Promise.resolve({
          items: path.includes("cursor=") ? [] : [insight],
          nextCursor: "cursor-one",
        })
      : normal(path, init),
  );
  render(<ManualInsightsClient />);
  await screen.findByText("Saved insight");
  click("Load older insights");
  await screen.findByRole("button", { name: "Retry older insights" });
  expect(screen.getByRole("alert").textContent).toContain("Refresh insights");
  expect(
    h.request.mock.calls.filter(([path]) => path.includes("cursor=")),
  ).toHaveLength(1);
});

it("does not restore a history snapshot's title or continuation after a newer exact citation expiry", async () => {
  h.rawHistory = true;
  let due = false;
  const normal = implementation();
  h.transport.mockImplementation((path, init) => {
    if (path.includes("/insights?"))
      return Promise.resolve({
        items: [insight],
        nextCursor: "old-snapshot-cursor",
      });
    if (due && path.endsWith(`/evidence/${evidence.id}`))
      return Promise.resolve({ ...evidence, expired: true, excerpt: "" });
    return normal(path, init);
  });
  render(<ManualInsightsClient />);
  await screen.findByText("Saved insight");
  click("Open insight");
  await screen.findByText("Private insight body");
  due = true;
  click("Refresh insights");
  await screen.findByText(
    /Content retention expired. Reload insights for current summaries/,
  );
  expect(screen.queryByText("Saved insight")).toBeNull();
  expect(screen.queryByText("Private insight body")).toBeNull();
  expect(
    screen.queryByRole("button", { name: "Load older insights" }),
  ).toBeNull();
});
it("clears retained current detail when a later history page reveals its expiry and preserves the safe list", async () => {
  h.rawHistory = true;
  let due = false;
  const old = {
    ...insight,
    id: "33333333-3333-4333-8333-333333333333",
    title: "Older selected insight",
  };
  const expired = {
    ...old,
    expired: true,
    title: "Expired insight",
    body: "",
    sources: [],
  };
  const normal = implementation();
  h.transport.mockImplementation((path, init) => {
    if (path.includes("/insights?"))
      return Promise.resolve(
        path.includes("cursor=")
          ? { items: [due ? expired : old], nextCursor: null }
          : { items: [insight], nextCursor: "cursor-one" },
      );
    if (path.endsWith(`/insights/${old.id}`))
      return Promise.resolve(due ? expired : old);
    return normal(path, init);
  });
  render(<ManualInsightsClient />);
  await screen.findByText("Saved insight");
  click("Load older insights");
  await screen.findByText("Older selected insight");
  fireEvent.click(screen.getAllByRole("button", { name: "Open insight" })[1]);
  await screen.findByText("Private insight body");
  click("Refresh insights");
  await screen.findByRole("button", { name: "Reload insight" });
  click("Reload insight");
  await screen.findByText("Private insight body");
  due = true;
  click("Load older insights");
  await screen.findByText("Expired insight");
  expect(screen.queryByText("Private insight body")).toBeNull();
  expect(screen.getByText("Saved insight")).toBeTruthy();
  expect(screen.queryByRole("button", { name: "Accept insight" })).toBeNull();
});

it.each(["expired-citation", "expired-list", "normal"])(
  "does not republish stale title when a newer citation check is decisive %s",
  async (state) => {
    const normal = h.transport.getMockImplementation();
    if (!normal) throw Error("Expected a current transport");
    let refresh = false;
    h.transport.mockImplementation(async (path, init) => {
      if (refresh && path.endsWith("/insights") && state === "expired-list")
        return [
          {
            ...insight,
            title: "Expired insight",
            body: "",
            sources: [],
            expired: true,
          },
        ];
      if (
        refresh &&
        path.endsWith("/evidence/" + evidence.id) &&
        state !== "normal"
      )
        return { ...evidence, expired: true, excerpt: "" };
      return normal(path, init);
    });
    render(<ManualInsightsClient />);
    await screen.findByText("Saved insight");
    await act(async () => {
      click("Open insight");
    });
    await screen.findByText(insight.body);
    refresh = true;
    await act(async () => {
      click("Refresh insights");
    });
    if (state !== "normal") {
      expect(screen.queryByText(insight.body)).toBeNull();
      expect(screen.queryByText(insight.title)).toBeNull();
    } else expect(screen.queryByText(insight.body)).toBeTruthy();
  },
);

it("finds an older manual citation beyond the mixed100 cutoff and deliberately selects the exact current revision", async () => {
  const old = {
    ...evidence,
    id: "33333333-3333-4333-8333-333333333333",
    excerpt: "Older retained manual note",
    current_revision: 1,
    sourceClass: "manual_review",
    version: 1,
    reference_url: null,
    captured_at: "2026-12-01T00:00:00Z",
    provider: null,
    provider_version: null,
  };
  const current = {
    ...old,
    excerpt: "Reviewed current manual note",
    current_revision: 2,
    version: 2,
  };
  const normal = implementation();
  h.transport.mockImplementation((path, init) => {
    if (!init?.method && path.endsWith("/evidence"))
      return Promise.resolve(
        Array.from({ length: 100 }, (_, n) => ({
          ...evidence,
          id: `newer-${n}`,
          kind: "competitor_ad",
          origin: "provider",
          excerpt: "Newer unrelated observation",
        })),
      );
    if (path.includes("/evidence?view=manual&"))
      return Promise.resolve({ items: [old], nextCursor: null });
    if (path.endsWith(`/evidence/${old.id}`)) return Promise.resolve(current);
    return normal(path, init);
  });
  render(<ManualInsightsClient />);
  await screen.findByText("Saved insight");
  click("Add customer insight");
  await screen.findByLabelText("Insight title");
  fireEvent.change(screen.getByLabelText("Insight title"), {
    target: { value: "My retained draft" },
  });
  fireEvent.change(screen.getByLabelText("Insight body"), {
    target: { value: "My interpretation" },
  });
  expect(screen.queryByLabelText(/Older retained manual note/)).toBeNull();
  click("Browse manual customer history");
  const browser = await screen.findByRole("region", {
    name: "Manual citation history",
  });
  await within(browser).findByText(/Older retained manual note/);
  fireEvent.click(
    within(browser).getByRole("button", { name: "Review source" }),
  );
  await within(browser).findByText("Reviewed current manual note");
  expect(within(browser).getByText(/Source changed/)).toBeTruthy();
  expect(screen.getByLabelText("Insight title")).toHaveProperty(
    "value",
    "My retained draft",
  );
  expect(h.request.mock.calls.some(([, init]) => init?.method)).toBe(false);
  fireEvent.click(
    within(browser).getByRole("button", { name: "Select reviewed revision 2" }),
  );
  click("Save insight");
  await screen.findByText("Insight saved.");
  const write = h.request.mock.calls.find(([, init]) => init?.method);
  expect(JSON.parse(write?.[1].body)).toEqual({
    kind: "customer",
    title: "My retained draft",
    body: "My interpretation",
    sources: [{ evidenceId: old.id, revision: 2 }],
  });
});

it("preserves selected revisions and draft edits until deliberate older citation replacement", async () => {
  const listed = { ...evidence, sourceClass: "manual_review", version: 3 };
  const normal = implementation();
  let resolve!: (value: unknown) => void;
  h.transport.mockImplementation((path, init) => {
    if (path.includes("/evidence?view=manual&"))
      return Promise.resolve({ items: [listed], nextCursor: null });
    if (path.endsWith(`/evidence/${evidence.id}`))
      return new Promise((yes) => {
        resolve = yes;
      });
    return normal(path, init);
  });
  render(<ManualInsightsClient />);
  await screen.findByText("Saved insight");
  click("Add customer insight");
  await screen.findByLabelText(/Customer observation/);
  fireEvent.change(screen.getByLabelText("Insight title"), {
    target: { value: "My draft" },
  });
  fireEvent.change(screen.getByLabelText("Insight body"), {
    target: { value: "My draft body" },
  });
  fireEvent.click(screen.getByLabelText(/Customer observation/));
  click("Browse manual customer history");
  await screen.findByRole("button", { name: "Review source" });
  click("Review source");
  expect(screen.getByRole("button", { name: "Save insight" })).toHaveProperty(
    "disabled",
    true,
  );
  expect(
    screen.getByRole("button", { name: "Refresh insights" }),
  ).toHaveProperty("disabled", true);
  await act(async () =>
    resolve({
      ...listed,
      current_revision: 4,
      version: 4,
      excerpt: "Corrected customer note",
    }),
  );
  await screen.findByRole("button", { name: "Select reviewed revision 4" });
  expect(screen.getByText(/Citation.*Revision 3/)).toBeTruthy();
  expect(screen.getByRole("button", { name: "Save insight" })).toHaveProperty(
    "disabled",
    true,
  );
  expect(screen.getByLabelText("Insight body")).toHaveProperty(
    "value",
    "My draft body",
  );
  click("Select reviewed revision 4");
  expect(screen.getByRole("button", { name: "Save insight" })).toHaveProperty(
    "disabled",
    false,
  );
  click("Save insight");
  await screen.findByText("Insight saved.");
  expect(
    JSON.parse(h.request.mock.calls.find(([, init]) => init?.method)?.[1].body)
      .sources,
  ).toEqual([{ evidenceId: evidence.id, revision: 4 }]);
});
it("retains the exact acknowledged retry after choosing an older manual citation", async () => {
  const old = {
    ...evidence,
    id: "33333333-3333-4333-8333-333333333333",
    sourceClass: "manual_review",
    version: 3,
    excerpt: "Older note",
  };
  const normal = implementation();
  let fail = true;
  h.transport.mockImplementation((path, init) => {
    if (init?.method && fail)
      throw new ApiError("INTERNAL_ERROR", "Lost reply", 503);
    if (path.includes("/evidence?view=manual&"))
      return Promise.resolve({ items: [old], nextCursor: null });
    if (path.endsWith(`/evidence/${old.id}`)) return Promise.resolve(old);
    return normal(path, init);
  });
  render(<ManualInsightsClient />);
  await screen.findByText("Saved insight");
  click("Add customer insight");
  await screen.findByLabelText("Insight title");
  fireEvent.change(screen.getByLabelText("Insight title"), {
    target: { value: "Retained intent" },
  });
  fireEvent.change(screen.getByLabelText("Insight body"), {
    target: { value: "Interpretation" },
  });
  click("Browse manual customer history");
  await screen.findByRole("button", { name: "Review source" });
  click("Review source");
  await screen.findByRole("button", { name: "Select reviewed revision 3" });
  click("Select reviewed revision 3");
  click("Save insight");
  await screen.findByRole("button", { name: "Retry exact command" });
  const before = h.request.mock.calls.filter(([, init]) => init?.method)[0];
  expect(
    screen.getByRole("button", { name: "Browse manual customer history" }),
  ).toHaveProperty("disabled", true);
  fail = false;
  click("Retry exact command");
  await screen.findByText("Insight saved.");
  const writes = h.request.mock.calls.filter(([, init]) => init?.method);
  expect(writes).toHaveLength(2);
  expect(writes[1]).toEqual(before);
});
it("does not retain a selectable older citation after exact access withdrawal", async () => {
  const listed = { ...evidence, sourceClass: "manual_review", version: 3 };
  const normal = implementation();
  h.transport.mockImplementation((path, init) => {
    if (path.includes("/evidence?view=manual&"))
      return Promise.resolve({ items: [listed], nextCursor: null });
    if (path.endsWith(`/evidence/${evidence.id}`))
      throw new ApiError("FORBIDDEN", "No access", 403);
    return normal(path, init);
  });
  render(<ManualInsightsClient />);
  await screen.findByText("Saved insight");
  click("Add customer insight");
  await screen.findByLabelText(/Customer observation/);
  fireEvent.change(screen.getByLabelText("Insight title"), {
    target: { value: "Private interpretation" },
  });
  fireEvent.click(screen.getByLabelText(/Customer observation/));
  click("Browse manual customer history");
  await screen.findByRole("button", { name: "Review source" });
  click("Review source");
  await screen.findByText("A cited source is unavailable. Reload insights.");
  expect(screen.queryByLabelText("Insight title")).toBeNull();
  expect(screen.queryByText(/Customer observation/)).toBeNull();
  expect(h.request.mock.calls.some(([, init]) => init?.method)).toBe(false);
});
const priorInsight = {
  ...insight,
  id: "33333333-3333-4333-8333-333333333333",
  title: "Insight initially on the next page",
  body: "Time-bound private insight",
};
function initialHistoryRows(item: typeof insight) {
  const { sources: _, ...summary } = item;
  return Array.from({ length: 25 }, (_, i) => ({
    ...summary,
    id: "44444444-4444-4444-8444-" + String(i + 1).padStart(12, "0"),
    title: `First page ${i + 1}`,
  }));
}
it.each([
  "time expired",
  "edited",
  "healthy",
  "archive",
  "exact read missing",
  "temporary failure",
  "wrong record",
  "exact read denied",
] as const)(
  "history isolation verifies the retained older-page editor on refresh when %s",
  async (state) => {
    h.rawHistory = true;
    const first = initialHistoryRows(insight);
    const { sources: _, ...summary } = priorInsight;
    let refreshed = false;
    const normal = implementation();
    h.transport.mockImplementation(async (path, init) => {
      if (path.includes("/insights?")) {
        if (path.includes("cursor="))
          return { items: [summary], nextCursor: null };
        return { items: first, nextCursor: "older" };
      }
      if (path.endsWith("/insights/" + priorInsight.id)) {
        if (refreshed && state === "time expired")
          return {
            ...priorInsight,
            title: "Expired insight",
            body: "",
            sources: [],
            expired: true,
          };
        if (refreshed && state === "edited")
          return {
            ...priorInsight,
            title: "Saved by someone else",
            version: 5,
          };
        if (refreshed && state === "archive")
          return { ...priorInsight, status: "archived", version: 5 };
        if (refreshed && state === "temporary failure") throw Error("offline");
        if (refreshed && state === "wrong record") return insight;
        if (refreshed && state === "exact read denied")
          throw new ApiError("FORBIDDEN", "No access.", 403);
        if (refreshed && state === "exact read missing")
          throw new ApiError("NOT_FOUND", "No longer visible.", 404);
        return priorInsight;
      }
      return normal(path, init);
    });
    render(<ManualInsightsClient />);
    await screen.findByText("First page 1");
    await act(async () => {
      click("Load older insights");
    });
    await act(async () => {
      fireEvent.click(
        screen.getAllByRole("button", { name: "Open insight" })[25],
      );
    });
    await screen.findByText(priorInsight.body);
    await act(async () => {
      click("Edit insight");
    });
    const body = await screen.findByDisplayValue(priorInsight.body);
    fireEvent.change(body, { target: { value: "My local note" } });
    refreshed = true;
    await act(async () => {
      click("Refresh insights");
    });
    const save = screen.queryByRole("button", {
      name: "Save insight",
    }) as HTMLButtonElement | null;
    const calls = h.request.mock.calls.filter(([path]) =>
      path.endsWith("/insights/" + priorInsight.id),
    );
    expect(h.request.mock.calls.some(([, init]) => init?.method)).toBe(false);
    expect(calls).toHaveLength(2);
    if (state === "temporary failure" || state === "wrong record") {
      expect(
        screen.queryByText(/Refresh insights to verify its saved version/),
      ).toBeTruthy();
      expect(screen.queryByDisplayValue("My local note")).toBeNull();
      expect(
        screen.queryByRole("button", { name: "Recheck draft sources" }),
      ).toBeNull();
      expect(save).toBeNull();
      refreshed = false;
      await act(async () => {
        click("Refresh insights");
      });
      expect(screen.getByDisplayValue("My local note")).toBeTruthy();
      expect(
        screen.getByRole("button", { name: "Save insight" }),
      ).toHaveProperty("disabled", false);
      expect(h.request.mock.calls.some(([, init]) => init?.method)).toBe(false);
    } else if (state === "healthy") {
      expect(screen.queryByDisplayValue("My local note")).toBeTruthy();
      expect(save?.disabled).toBe(false);
    } else {
      const content = !!screen.queryByDisplayValue(priorInsight.title);
      expect({
        enabled: !!save && !save.disabled,
        content,
        reads: calls.length,
      }).toMatchObject({
        enabled: false,
        ...(state === "time expired" ||
        state === "exact read missing" ||
        state === "exact read denied"
          ? { content: false }
          : {}),
      });
    }
  },
);
it.each(["denied", "capability offline", "unsupported", "supported"] as const)(
  "history isolation does not offer an unusable trend continuation after %s",
  async (scenario) => {
    h.rawHistory = true;
    let refreshed = false;
    const first = initialHistoryRows(trendInsight);
    const { sources: _, ...older } = {
      ...priorInsight,
      kind: "trend",
      title: "Older trend",
    };
    h.transport.mockImplementation(async (path, init) => {
      if (path.endsWith("/capabilities")) {
        if (refreshed && scenario === "denied")
          throw new ApiError("FORBIDDEN", "Forbidden", 403);
        if (refreshed && scenario === "capability offline")
          throw Error("Offline");
        return {
          research: {
            privacy: true,
            manualTrends: !refreshed || scenario === "supported",
          },
        };
      }
      if (path.includes("view=trend"))
        return path.includes("cursor=")
          ? { items: [older], nextCursor: null }
          : { items: first, nextCursor: "older" };
      return { items: [insight], nextCursor: null };
    });
    render(<ManualInsightsClient />);
    await screen.findByText(insight.title);
    await act(async () => {
      click("Trend insights");
    });
    await screen.findByText("First page 1");
    refreshed = true;
    await act(async () => {
      click("Refresh insights");
    });
    const button = screen.queryByRole("button", {
      name: "Load older insights",
    });
    if (button)
      await act(async () => {
        fireEvent.click(button);
      });
    expect(h.request.mock.calls.some(([, init]) => init?.method)).toBe(false);
    expect({
      first: !!screen.queryByText("First page 1"),
      older: !!screen.queryByText("Older trend"),
    }).toEqual({
      first: scenario === "supported",
      older: scenario === "supported",
    });
  },
);

it.each(["accept", "archive", "return to verified history"] as const)(
  "retains the original uncertain %s command without dispatching it from a recent read-only view",
  async (action) => {
    h.rawHistory = true;
    if (action === "archive") h.privacy = false;
    let missing = false;
    const normal = implementation();
    const writes: RequestInit[] = [];
    h.transport.mockImplementation(async (path, init) => {
      if (init?.method) {
        writes.push(init);
        if (writes.length === 1) throw Error("Lost original reply");
        return {
          ...insight,
          status: action === "archive" ? "archived" : "accepted",
          version: 5,
        };
      }
      if (path.includes("/insights?")) {
        if (missing)
          throw new ApiError(
            "PROVIDER_UNAVAILABLE",
            "Signing unavailable",
            503,
            { history: "key_unavailable" },
          );
        return { items: [insight], nextCursor: null };
      }
      if (path.endsWith("/insights")) return [insight];
      return normal(path, init);
    });
    render(<ManualInsightsClient />);
    await screen.findByText(insight.title);
    await act(async () => {
      click("Open insight");
    });
    click(action === "archive" ? "Archive insight" : "Accept insight");
    await act(async () => {
      click(action === "archive" ? "Confirm archive" : "Confirm acceptance");
    });
    await screen.findByRole("button", { name: "Retry exact command" });
    missing = true;
    await act(async () => {
      click("Refresh insights");
    });
    await act(async () => {
      click("Read recent insights");
    });
    await screen.findByText(/Recent read-only view covers/);
    expect(writes).toHaveLength(1);
    missing = false;
    if (action === "return to verified history") {
      await act(async () => {
        click("Return to insight history");
      });
      await act(async () => {
        click("Retry exact command");
      });
      expect(writes).toHaveLength(2);
      expect(writes[1].body).toBe(writes[0].body);
      expect(writes[1].headers).toEqual(writes[0].headers);
    } else {
      const retry = screen.queryByRole("button", {
        name: "Retry exact command",
      });
      if (retry)
        await act(async () => {
          fireEvent.click(retry);
        });
      expect(writes).toHaveLength(1);
    }
  },
);
it("only allows authoring after a configured history read proves the ordinary command key is back", async () => {
  h.rawHistory = true;
  let missing = true;
  const normal = implementation();
  h.transport.mockImplementation(async (path, init) => {
    if (path.includes("/insights?")) {
      if (missing)
        throw new ApiError("PROVIDER_UNAVAILABLE", "Signing unavailable", 503, {
          history: "key_unavailable",
        });
      return { items: [insight], nextCursor: null };
    }
    return normal(path, init);
  });
  render(<ManualInsightsClient />);
  await screen.findByRole("button", { name: "Read recent insights" });
  const add = () =>
    screen.queryByRole("button", {
      name: "Add customer insight",
    }) as HTMLButtonElement | null;
  const enabled = !!add() && !add()?.disabled;
  h.transport.mockImplementationOnce(async () => {
    throw Error("offline");
  });
  await act(async () => {
    click("Refresh insights");
  });
  expect(!!add() && !add()?.disabled).toBe(false);
  missing = false;
  await act(async () => {
    click("Refresh insights");
  });
  expect(add()?.disabled).toBe(false);
  expect(enabled).toBe(false);
});

it.each([
  "absent signing key",
  "ordinary transport failure",
  "typed refusal on first page",
  "denied",
  "recovered",
] as const)(
  "treats a proven missing command key consistently after %s",
  async (scenario) => {
    h.rawHistory = true;
    h.privacy = false;
    let missing = false;
    const first = initialHistoryRows(insight);
    const selected = { ...insight, id: first[0].id, title: first[0].title };
    const normal = implementation();
    h.transport.mockImplementation(async (path, init) => {
      if (init?.method) throw Error("Unexpected write");
      if (path.includes("/insights?")) {
        if (missing && scenario === "ordinary transport failure")
          throw new ApiError("PROVIDER_UNAVAILABLE", "Unavailable.", 503);
        if (missing && scenario === "denied")
          throw new ApiError("FORBIDDEN", "Denied.", 403);
        if (missing)
          throw new ApiError(
            "PROVIDER_UNAVAILABLE",
            "Signing unavailable",
            503,
            { history: "key_unavailable" },
          );
        return { items: first, nextCursor: "older" };
      }
      if (path.endsWith("/insights/" + selected.id)) return selected;
      return normal(path, init);
    });
    render(<ManualInsightsClient />);
    await screen.findByText(selected.title);
    await act(async () => {
      fireEvent.click(
        screen.getAllByRole("button", { name: "Open insight" })[0],
      );
    });
    expect(
      screen.getByRole("button", { name: "Archive insight" }),
    ).toHaveProperty("disabled", false);
    missing = true;
    await act(async () => {
      click(
        scenario === "typed refusal on first page"
          ? "Refresh insights"
          : "Load older insights",
      );
    });
    const readRecent = () =>
      screen.queryByRole("button", { name: "Read recent insights" });
    const archive = () =>
      screen.queryByRole("button", {
        name: "Archive insight",
      }) as HTMLButtonElement | null;
    if (scenario === "recovered") {
      expect(readRecent()).toBeTruthy();
      expect(archive()).toBeNull();
      expect(
        screen.queryByRole("button", { name: /older insights/i }),
      ).toBeNull();
      missing = false;
      await act(async () => {
        click("Refresh insights");
      });
      expect(readRecent()).toBeNull();
      expect(archive()?.disabled).toBe(false);
      expect(screen.getByText(/owners can archive them/)).toBeTruthy();
    } else if (
      scenario === "absent signing key" ||
      scenario === "typed refusal on first page"
    ) {
      expect(screen.queryByText(/owners can archive them/)).toBeNull();
      expect(
        screen.getByText(/Archiving requires signed history/),
      ).toBeTruthy();
      expect({
        fallback: !!readRecent(),
        write: !!archive() && !archive()?.disabled,
      }).toEqual({ fallback: true, write: false });
    } else {
      expect(readRecent()).toBeNull();
    }
    expect(h.request.mock.calls.some(([, init]) => init?.method)).toBe(false);
  },
);

it("keeps the enriched insight notice consistent when both capability and signed history reads fail", async () => {
  h.rawHistory = true;
  const enriched = { ...insight, limitations: "Limited observation" };
  const normal = implementation();
  h.transport.mockImplementation(async (path, init) => {
    if (init?.method) throw Error("Unexpected write");
    if (path.endsWith("/capabilities"))
      throw new ApiError("PROVIDER_UNAVAILABLE", "Unavailable", 503);
    if (path.includes("/insights?"))
      throw new ApiError(
        "PROVIDER_UNAVAILABLE",
        "History signing unavailable",
        503,
        { history: "key_unavailable" },
      );
    if (path.endsWith("/insights")) return [enriched];
    if (path.endsWith(`/insights/${insight.id}`)) return enriched;
    return normal(path, init);
  });
  render(<ManualInsightsClient />);
  fireEvent.click(
    await screen.findByRole("button", { name: "Read recent insights" }),
  );
  fireEvent.click(await screen.findByRole("button", { name: "Open insight" }));
  await screen.findByText(/Observation detail support is unavailable/);
  expect(screen.getByText(/Archiving requires signed history/)).toBeTruthy();
  expect(screen.queryByRole("button", { name: "Archive insight" })).toBeNull();
  expect(screen.queryByText(/can be archived/)).toBeNull();
  expect(h.request.mock.calls.some(([, init]) => init?.method)).toBe(false);
});
it("describes an expired insight accurately in the recent read-only view", async () => {
  h.privacy = false;
  h.rawHistory = true;
  const due = {
    ...insight,
    expired: true,
    title: "Expired insight",
    body: "",
    sources: [],
  };
  const normal = implementation();
  h.transport.mockImplementation(async (path, init) => {
    if (init?.method) throw Error("Unexpected write");
    if (path.includes("/insights?"))
      throw new ApiError(
        "PROVIDER_UNAVAILABLE",
        "History signing unavailable",
        503,
        { history: "key_unavailable" },
      );
    if (path.endsWith("/insights")) return [due];
    if (path.endsWith(`/insights/${insight.id}`)) return due;
    return normal(path, init);
  });
  render(<ManualInsightsClient />);
  fireEvent.click(
    await screen.findByRole("button", { name: "Read recent insights" }),
  );
  fireEvent.click(await screen.findByRole("button", { name: "Open insight" }));
  const notice = await screen.findByText(/Insight retention expired/);
  expect(notice.textContent).toBe(
    "Insight retention expired. Content is unavailable.",
  );
  expect(screen.queryByRole("button", { name: "Archive insight" })).toBeNull();
  expect(screen.queryByText(/owners can archive them/)).toBeNull();
  expect(screen.getByText(/Archiving requires signed history/)).toBeTruthy();
  expect(h.request.mock.calls.some(([, init]) => init?.method)).toBe(false);
});

it.each(["typed missing key", "ordinary outage", "unmatched marker"] as const)(
  "keeps a healthy local editor through manual citation history %s",
  async (scenario) => {
    const normal = implementation();
    h.transport.mockImplementation(async (path, init) => {
      if (path.includes("/evidence?view=manual&"))
        throw new ApiError(
          scenario === "unmatched marker"
            ? "INTERNAL_ERROR"
            : "PROVIDER_UNAVAILABLE",
          "Signing unavailable",
          503,
          scenario === "ordinary outage"
            ? undefined
            : { history: "key_unavailable" },
        );
      return normal(path, init);
    });
    render(<ManualInsightsClient />);
    await screen.findByText("Saved insight");
    click("Add customer insight");
    await screen.findByLabelText("Insight title");
    fireEvent.change(screen.getByLabelText("Insight title"), {
      target: { value: "Retained healthy local draft" },
    });
    fireEvent.change(screen.getByLabelText("Insight body"), {
      target: { value: "Retained interpretation" },
    });
    fireEvent.click(screen.getByLabelText(/Customer observation/));
    await act(async () => click("Browse manual customer history"));
    if (scenario === "typed missing key") {
      await screen.findByRole("button", { name: "Read recent insights" });
      expect(screen.queryByRole("button", { name: "Save insight" })).toBeNull();
      click("Read recent insights");
      await screen.findByRole("button", { name: "Return to insight history" });
      expect(screen.queryByRole("button", { name: "Save insight" })).toBeNull();
      click("Return to insight history");
      await screen.findByLabelText("Insight title");
    } else {
      await screen.findByText(
        "Manual citation history could not be read. Reload history to retry.",
      );
      expect(
        screen.queryByRole("button", { name: "Read recent insights" }),
      ).toBeNull();
    }
    expect(screen.getByLabelText("Insight title")).toHaveProperty(
      "value",
      "Retained healthy local draft",
    );
    expect(screen.getByLabelText("Insight body")).toHaveProperty(
      "value",
      "Retained interpretation",
    );
    expect(screen.getByLabelText(/Customer observation/)).toHaveProperty(
      "checked",
      true,
    );
    expect(h.request.mock.calls.some(([, init]) => init?.method)).toBe(false);
  },
);
it("suspends the exact pending command after manual history proves key loss and resumes only after explicit signed refresh", async () => {
  const normal = implementation();
  let resolveHistory!: (value: unknown) => void;
  let rejectHistory!: (cause: unknown) => void;
  const held = new Promise((resolve, reject) => {
    resolveHistory = resolve;
    rejectHistory = reject;
  });
  void resolveHistory;
  let fail = true;
  h.transport.mockImplementation(async (path, init) => {
    if (path.includes("/evidence?view=manual&")) return held;
    if (init?.method && fail)
      throw new ApiError("INTERNAL_ERROR", "Lost reply", 503);
    return normal(path, init);
  });
  render(<ManualInsightsClient />);
  await screen.findByText("Saved insight");
  click("Add customer insight");
  await screen.findByLabelText("Insight title");
  fireEvent.change(screen.getByLabelText("Insight title"), {
    target: { value: "Exact pending intent" },
  });
  fireEvent.change(screen.getByLabelText("Insight body"), {
    target: { value: "My exact body" },
  });
  fireEvent.click(screen.getByLabelText(/Customer observation/));
  click("Browse manual customer history");
  click("Save insight");
  await screen.findByRole("button", { name: "Retry exact command" });
  const before = h.request.mock.calls.filter(([, init]) => init?.method)[0];
  await act(async () =>
    rejectHistory(
      new ApiError("PROVIDER_UNAVAILABLE", "Signing unavailable", 503, {
        history: "key_unavailable",
      }),
    ),
  );
  await screen.findByRole("button", { name: "Read recent insights" });
  expect(
    screen.getByRole("button", { name: "Retry exact command" }),
  ).toHaveProperty("disabled", true);
  expect(h.request.mock.calls.filter(([, init]) => init?.method)).toHaveLength(
    1,
  );
  await act(async () => click("Refresh insights"));
  expect(
    screen.getByRole("button", { name: "Retry exact command" }),
  ).toHaveProperty("disabled", false);
  fail = false;
  click("Retry exact command");
  await screen.findByText("Insight saved.");
  const writes = h.request.mock.calls.filter(([, init]) => init?.method);
  expect(writes).toHaveLength(2);
  expect(writes[1]).toEqual(before);
});

const pickerOld = {
  ...evidence,
  id: "33333333-3333-4333-8333-333333333333",
  sourceClass: "manual_review",
  version: 3,
  excerpt: "Older private note",
};
const pickerFixed = {
  ...pickerOld,
  version: 4,
  current_revision: 4,
  excerpt: "Corrected older private note",
};
const pickerOther = {
  ...evidence,
  sourceClass: "manual_observation",
  version: 3,
};
const pickerWrites = () =>
  h.request.mock.calls.filter(([, init]) => init?.method);
async function pickerNew() {
  render(<ManualInsightsClient />);
  await screen.findByText("Saved insight");
  click("Add customer insight");
  await screen.findByLabelText("Insight title");
  fireEvent.change(screen.getByLabelText("Insight title"), {
    target: { value: "My retained new draft" },
  });
  fireEvent.change(screen.getByLabelText("Insight body"), {
    target: { value: "Draft body" },
  });
}
async function pickerCommitChoice(revision: number) {
  click("Review source");
  const select = "Select reviewed revision " + revision;
  await screen.findByRole("button", { name: select });
  click(select);
}
it.each(["discovery", "exact review", "older page"] as const)(
  "picker knows a selected older revision was corrected from %s and must retain its order until explicit substitution",
  async (state) => {
    let corrected = false;
    const normal = implementation();
    h.transport.mockImplementation(async (path, init) => {
      if (path.includes("/evidence?view=manual&")) {
        if (corrected && state === "older page" && !path.includes("cursor="))
          return { items: [pickerOther], nextCursor: "signed+end" };
        return {
          items: [
            corrected && state !== "exact review" ? pickerFixed : pickerOld,
          ],
          nextCursor: null,
        };
      }
      if (path.endsWith("/evidence/" + pickerOld.id))
        return corrected ? pickerFixed : pickerOld;
      if (path.endsWith("/evidence")) return [pickerOther];
      if (init?.method && JSON.parse(init.body).sources[0]?.revision === 3)
        throw new ApiError(
          "CONFLICT",
          "The record changed. Refresh and try again.",
          409,
        );
      return normal(path, init);
    });
    await pickerNew();
    click("Browse manual customer history");
    await screen.findByRole("button", { name: "Review source" });
    await pickerCommitChoice(3);
    fireEvent.click(screen.getByLabelText(/Customer observation/));
    expect(screen.getByText(/2 of 100/)).toBeTruthy();
    corrected = true;
    await act(async () => click("Reload citation history"));
    if (state === "older page")
      await act(async () => click("Load older manual citations"));
    if (state !== "exact review") {
      await screen.findByText(/Corrected older private note/);
      expect
        .soft(screen.getByRole("button", { name: "Save insight" }))
        .toHaveProperty("disabled", true);
      await act(async () => click("Save insight"));
      expect(pickerWrites()).toHaveLength(0);
    }
    const article = within(
      screen.getByRole("region", { name: "Manual citation history" }),
    )
      .getByText(
        state === "exact review"
          ? /Older private note · Revision/
          : /Corrected older private note · Revision/,
      )
      .closest("article");
    fireEvent.click(
      within(article!).getByRole("button", { name: "Review source" }),
    );
    await screen.findByRole("button", { name: "Select reviewed revision 4" });
    expect(screen.getByRole("button", { name: "Save insight" })).toHaveProperty(
      "disabled",
      true,
    );
    click("Select reviewed revision 4");
    expect(screen.getByLabelText("Insight title")).toHaveProperty(
      "value",
      "My retained new draft",
    );
    click("Save insight");
    await screen.findByText("Insight saved.");
    expect(JSON.parse(pickerWrites()[0][1].body).sources).toEqual([
      { evidenceId: pickerOld.id, revision: 4 },
      { evidenceId: pickerOther.id, revision: 3 },
    ]);
  },
);

it.each(["legacy", "complete"] as const)(
  "picker respects the actual manual trend citation metadata contract for %s heads",
  async (state) => {
    h.manualTrends = true;
    const normal = implementation();
    const historical = {
      ...evidence,
      id: "55555555-5555-4555-8555-555555555555",
      kind: "trend_source",
      origin: "manual",
      version: 3,
      sourceClass: "manual_observation",
      excerpt: "Retained manual trend.",
      provider: null,
      provider_version: null,
      external_id: null,
      reference_url: null,
      windowStart: state === "legacy" ? null : "2026-12-01T00:00:00.000Z",
      windowEnd: state === "legacy" ? null : "2026-12-05T00:00:00.000Z",
      limitations: state === "legacy" ? null : "Unverified sample",
    };
    h.transport.mockImplementation(async (path, init) => {
      if (path.includes("/evidence?view=manual-trends&"))
        return { items: [historical], nextCursor: null };
      if (path.endsWith("/evidence/" + historical.id)) return historical;
      if (path.endsWith("/evidence")) return [];
      if (init?.method && state === "legacy")
        throw new ApiError(
          "CONFLICT",
          "The record changed. Refresh and try again.",
          409,
        );
      return normal(path, init);
    });
    render(<ManualInsightsClient />);
    await screen.findByText("Saved insight");
    click("Add customer insight");
    await screen.findByLabelText("Insight title");
    fireEvent.change(screen.getByLabelText("Insight title"), {
      target: { value: "Healthy title" },
    });
    fireEvent.change(screen.getByLabelText("Insight body"), {
      target: { value: "Healthy draft" },
    });
    await act(async () => click("Browse manual trend history"));
    await screen.findByText(/Retained manual trend/);
    const review = screen.queryByRole("button", { name: "Review source" });
    if (review) await act(async () => fireEvent.click(review));
    const select = screen.queryByRole("button", {
      name: "Select reviewed revision 3",
    });
    if (select) await act(async () => fireEvent.click(select));
    await act(async () => click("Save insight"));
    const writes = h.transport.mock.calls.filter(([, init]) => init?.method);
    if (state === "legacy") {
      expect.soft(writes).toHaveLength(0);
      expect(screen.getByLabelText("Insight title")).toHaveProperty(
        "disabled",
        false,
      );
    } else {
      expect(writes).toHaveLength(1);
      expect(JSON.parse(writes[0][1].body).sources).toEqual([
        { evidenceId: historical.id, revision: 3 },
      ]);
    }
  },
);

it.each(["add", "replace"] as const)(
  "at 100 selections the picker cannot silently ignore an explicit %s",
  async (mode) => {
    const normal = implementation();
    const many = Array.from({ length: 100 }, (_, i) => ({
      ...evidence,
      id: "90000000-0000-4000-8000-" + String(i + 1).padStart(12, "0"),
      version: 3,
      sourceClass: "manual_observation",
      excerpt: "Bulk source " + i,
    }));
    const target = {
      ...many[40],
      id:
        mode === "replace"
          ? many[40].id
          : "30000000-0000-4000-8000-000000000001",
      version: 4,
      current_revision: 4,
      excerpt: "Picker target",
    };
    let began = false;
    h.transport.mockImplementation(async (path, init) => {
      if (init?.method) return insight;
      if (path.endsWith("/insights/" + insight.id))
        return {
          ...insight,
          sources: many.map((r) => ({
            evidence_id: r.id,
            revision: r.current_revision,
          })),
        };
      if (path.endsWith("/evidence")) return many;
      if (path.includes("/evidence?view=manual&")) {
        began = true;
        return { items: [target], nextCursor: null };
      }
      if (began && path.endsWith("/evidence/" + target.id)) return target;
      if (path.includes("/evidence/"))
        return many.find((r) => path.endsWith("/" + r.id));
      return normal(path, init);
    });
    render(<ManualInsightsClient />);
    await screen.findByText("Saved insight");
    await act(async () => click("Open insight"));
    await act(async () => click("Edit insight"));
    expect(screen.getByText(/100 of 100 citations/)).toBeTruthy();
    await act(async () => click("Browse manual customer history"));
    await act(async () => click("Review source"));
    const choose = screen.queryByRole("button", {
      name: "Select reviewed revision 4",
    });
    if (mode === "add") {
      expect(choose).toBeTruthy();
      expect(choose).toHaveProperty("disabled", true);
      expect(screen.getByText(/Citation limit reached/)).toBeTruthy();
      if (choose && !(choose as HTMLButtonElement).disabled) {
        fireEvent.click(choose);
        expect(screen.getByLabelText(/Picker target/)).toHaveProperty(
          "checked",
          false,
        );
        expect(
          screen.queryByText(
            /remove .*citation|citation limit|maximum .*citation/i,
          ),
        ).not.toBeNull();
      }
    } else {
      expect(choose).toBeTruthy();
      fireEvent.click(choose!);
      await act(async () => click("Save insight"));
      const body = JSON.parse(
        h.request.mock.calls.find(([, init]) => init?.method)?.[1].body,
      );
      expect(body.sources).toEqual(
        many.map((r, i) => ({ evidenceId: r.id, revision: i === 40 ? 4 : 3 })),
      );
    }
  },
);

it.each(["legacy", "complete"] as const)(
  "refuses legacy manual trend metadata in recent choices while preserving %s visibility",
  async (state) => {
    h.manualTrends = true;
    const normal = implementation();
    const manual = {
      ...trendEvidence,
      windowStart: state === "legacy" ? null : trendEvidence.windowStart,
      windowEnd: state === "legacy" ? null : trendEvidence.windowEnd,
      limitations: state === "legacy" ? null : trendEvidence.limitations,
    };
    h.transport.mockImplementation(async (path, init) =>
      path.endsWith("/evidence") ? [manual] : normal(path, init),
    );
    render(<ManualInsightsClient />);
    await screen.findByText("Saved insight");
    click("Add customer insight");
    await screen.findByLabelText("Insight title");
    fireEvent.change(screen.getByLabelText("Insight title"), {
      target: { value: "Healthy recent draft" },
    });
    fireEvent.change(screen.getByLabelText("Insight body"), {
      target: { value: "Healthy interpretation" },
    });
    const option = screen.getByRole("checkbox", {
      name: /Exact trend observation/,
    });
    expect(option).toHaveProperty("disabled", state === "legacy");
    fireEvent.click(option);
    if (state === "legacy") {
      expect(
        screen.getByText(/Correct these details in Evidence/),
      ).toBeTruthy();
      expect(
        screen.getByRole("button", { name: "Save insight" }),
      ).toHaveProperty("disabled", true);
    } else {
      expect(option).toHaveProperty("checked", true);
      expect(
        screen.getByRole("button", { name: "Save insight" }),
      ).toHaveProperty("disabled", false);
    }
    expect(h.request.mock.calls.some(([, init]) => init?.method)).toBe(false);
  },
);
it("retains an existing legacy trend citation for review while refusing stale eligibility", async () => {
  h.manualTrends = true;
  const normal = implementation();
  const legacy = {
    ...trendEvidence,
    windowStart: null,
    windowEnd: null,
    limitations: null,
  };
  h.transport.mockImplementation(async (path, init) =>
    path.endsWith(`/evidence/${legacy.id}`) || path.endsWith("/evidence")
      ? path.endsWith("/evidence")
        ? [legacy]
        : legacy
      : normal(path, init),
  );
  render(<ManualInsightsClient />);
  await screen.findByText("Saved insight");
  click("Open insight");
  await screen.findByText(insight.body);
  expect(screen.getByRole("button", { name: "Accept insight" })).toHaveProperty(
    "disabled",
    true,
  );
  click("Edit insight");
  await screen.findByLabelText("Insight title");
  expect(screen.getByLabelText("Insight title")).toHaveProperty(
    "value",
    insight.title,
  );
  expect(screen.getByRole("button", { name: "Save insight" })).toHaveProperty(
    "disabled",
    true,
  );
  expect(screen.getByText(/Correct these details in Evidence/)).toBeTruthy();
  click("Reload evidence choices");
  await screen.findByLabelText("Insight title");
  expect(screen.getByRole("button", { name: "Save insight" })).toHaveProperty(
    "disabled",
    true,
  );
  expect(h.request.mock.calls.some(([, init]) => init?.method)).toBe(false);
});
it("keeps a positively newer citation floor through older evidence-choice responses", async () => {
  let corrected = false;
  const normal = implementation();
  h.transport.mockImplementation(async (path, init) => {
    if (path.includes("/evidence?view=manual&"))
      return { items: [corrected ? pickerFixed : pickerOld], nextCursor: null };
    if (path.endsWith(`/evidence/${pickerOld.id}`)) return pickerOld;
    if (path.endsWith("/evidence")) return [pickerOther];
    return normal(path, init);
  });
  await pickerNew();
  click("Browse manual customer history");
  await screen.findByRole("button", { name: "Review source" });
  await pickerCommitChoice(3);
  fireEvent.click(screen.getByLabelText(/Customer observation/));
  corrected = true;
  await act(async () => click("Reload citation history"));
  expect(screen.getByRole("button", { name: "Save insight" })).toHaveProperty(
    "disabled",
    true,
  );
  await act(async () => click("Reload evidence choices"));
  expect(screen.getByLabelText("Insight title")).toHaveProperty(
    "value",
    "My retained new draft",
  );
  expect(screen.getByText(/2 of 100/)).toBeTruthy();
  expect(screen.getByRole("button", { name: "Save insight" })).toHaveProperty(
    "disabled",
    true,
  );
  expect(pickerWrites()).toHaveLength(0);
});
it("preserves an exact uncertain command when a held history page reveals a newer selected source", async () => {
  const normal = implementation();
  let held = false;
  let finish!: (value: unknown) => void;
  let first = true;
  h.transport.mockImplementation(async (path, init) => {
    if (init?.method && first) {
      first = false;
      throw new ApiError("INTERNAL_ERROR", "Lost reply", 503);
    }
    if (path.includes("/evidence?view=manual&"))
      return held
        ? new Promise((resolve) => {
            finish = resolve;
          })
        : { items: [pickerOld], nextCursor: null };
    if (path.endsWith(`/evidence/${pickerOld.id}`)) return pickerOld;
    return normal(path, init);
  });
  await pickerNew();
  click("Browse manual customer history");
  await screen.findByRole("button", { name: "Review source" });
  await pickerCommitChoice(3);
  held = true;
  click("Reload citation history");
  click("Save insight");
  await screen.findByRole("button", { name: "Retry exact command" });
  const original = pickerWrites()[0];
  await act(async () => finish({ items: [pickerFixed], nextCursor: null }));
  expect(pickerWrites()).toHaveLength(1);
  click("Retry exact command");
  await screen.findByText("Insight saved.");
  expect(pickerWrites()).toHaveLength(2);
  expect(pickerWrites()[1]).toEqual(original);
  expect(JSON.parse(original[1].body).sources).toEqual([
    { evidenceId: pickerOld.id, revision: 3 },
  ]);
});

it.each([
  "picker",
  "parent checkbox",
  "parent then older picker",
  "mixed expiry",
  "correction only",
  "expiry only",
] as const)(
  "citation refresh preserves source order and revision history for %s",
  async (mode) => {
    const normal = implementation();
    const expired = {
      ...pickerOther,
      id: "88888888-0000-4111-8111-000000000008",
      expired: true,
      excerpt: "",
      reference_url: null,
    };
    let corrected = false;
    let stage = "initial";
    h.transport.mockImplementation(async (path, init) => {
      if (path.includes("/evidence?view=manual&")) {
        if (stage === "mixed")
          return {
            items: [
              corrected ? pickerFixed : pickerOld,
              ...(mode === "correction only" ? [] : [expired]),
            ],
            nextCursor: null,
          };
        return {
          items: [corrected && stage !== "older" ? pickerFixed : pickerOld],
          nextCursor: null,
        };
      }
      if (path.endsWith("/evidence/" + pickerOld.id))
        return corrected && stage !== "older" ? pickerFixed : pickerOld;
      if (path.endsWith("/evidence/" + pickerOther.id)) return pickerOther;
      if (path.endsWith("/evidence")) return [pickerOther];
      if (
        init?.method &&
        corrected &&
        JSON.parse(init.body).sources.some(
          (r: { evidenceId: string; revision: number }) =>
            r.evidenceId === pickerOld.id && r.revision === 3,
        )
      )
        throw new ApiError(
          "CONFLICT",
          "The record changed. Refresh and try again.",
          409,
        );
      return normal(path, init);
    });
    await pickerNew();
    await act(async () => click("Browse manual customer history"));
    await pickerCommitChoice(3);
    fireEvent.click(screen.getByLabelText(/Customer observation/));
    expect(screen.getByText(/2 of 100/)).toBeTruthy();
    corrected = mode !== "expiry only";
    const page =
      mode === "mixed expiry" ||
      mode === "correction only" ||
      mode === "expiry only";
    if (page) {
      stage = "mixed";
      await act(async () => click("Reload citation history"));
    } else {
      stage = "parent";
      await act(async () => click("Reload evidence choices"));
      expect(
        screen.getByLabelText(/Corrected older private note/),
      ).toBeTruthy();
      expect(
        screen.getByRole("button", { name: "Save insight" }),
      ).toHaveProperty("disabled", true);
      if (mode === "parent checkbox")
        fireEvent.click(screen.getByLabelText(/Corrected older private note/));
      else {
        if (mode === "parent then older picker") stage = "older";
        await act(async () => click("Browse manual customer history"));
        const review = screen.queryByRole("button", { name: "Review source" });
        if (review) await act(async () => fireEvent.click(review));
        const choose = screen.queryByRole("button", {
          name:
            mode === "picker"
              ? "Select reviewed revision 4"
              : "Select reviewed revision 3",
        });
        if (choose) fireEvent.click(choose);
      }
    }
    const allowed = ["picker", "parent checkbox", "expiry only"].includes(mode);
    expect(screen.getByDisplayValue("My retained new draft")).toBeTruthy();
    await act(async () => click("Save insight"));
    const writes = pickerWrites().map(
      ([, init]) => JSON.parse(init.body).sources,
    );
    expect(writes).toEqual(
      allowed
        ? [
            [
              { evidenceId: pickerOld.id, revision: corrected ? 4 : 3 },
              { evidenceId: pickerOther.id, revision: 3 },
            ],
          ]
        : [],
    );
  },
);

it.each(["newer list", "ineligible detail", "retained review"] as const)(
  "never offers a previously reviewed revision after a correction from %s",
  async (source) => {
    const normal = implementation();
    let corrected = false;
    h.transport.mockImplementation(async (path, init) => {
      if (path.includes("/evidence?view=manual&"))
        return { items: [pickerOld], nextCursor: null };
      if (path.endsWith("/evidence/" + pickerOld.id)) {
        if (corrected && source === "ineligible detail")
          return { ...pickerFixed, sourceClass: null };
        if (corrected && source === "retained review") return pickerFixed;
        return pickerOld;
      }
      if (path.endsWith("/evidence"))
        return corrected && source === "newer list"
          ? [pickerOther, pickerFixed]
          : [pickerOther];
      return normal(path, init);
    });
    await pickerNew();
    await act(async () => click("Browse manual customer history"));
    await pickerCommitChoice(3);
    if (source === "retained review") {
      await act(async () => click("Review source"));
      expect(
        screen.getByRole("button", { name: "Select reviewed revision 3" }),
      ).toBeTruthy();
    }
    corrected = true;
    await act(async () =>
      click(
        source === "ineligible detail"
          ? "Review source"
          : "Reload evidence choices",
      ),
    );
    if (source === "ineligible detail") {
      corrected = false;
      await act(async () => click("Reload evidence choices"));
    }
    expect(
      screen.queryByRole("button", { name: "Select reviewed revision 3" }),
    ).toBeNull();
    expect(screen.getByRole("button", { name: "Save insight" })).toHaveProperty(
      "disabled",
      true,
    );
    await act(async () => click("Save insight"));
    expect(pickerWrites()).toHaveLength(0);
    expect(screen.getByDisplayValue("My retained new draft")).toBeTruthy();
  },
);

it.each(["unchanged", "unverified"] as const)(
  "restores a selected citation only after a verified reread (%s)",
  async (outcome) => {
    const normal = implementation();
    let rechecking = false;
    h.transport.mockImplementation(async (path, init) => {
      if (path.includes("/evidence?view=manual&"))
        return { items: [pickerOld], nextCursor: null };
      if (path.endsWith(`/evidence/${pickerOld.id}`))
        return rechecking && outcome === "unverified"
          ? { ...pickerOld, excerpt: "Inconsistent same-revision text" }
          : pickerOld;
      return normal(path, init);
    });
    await pickerNew();
    await act(async () => click("Browse manual customer history"));
    await pickerCommitChoice(3);
    const save = screen.getByRole("button", { name: "Save insight" });
    expect(save).toHaveProperty("disabled", false);

    rechecking = true;
    await act(async () => click("Review source"));
    expect(pickerWrites()).toHaveLength(0);
    if (outcome === "unverified") {
      expect(save).toHaveProperty("disabled", true);
      return;
    }
    expect(screen.queryByText(/unavailable or changed/)).toBeNull();
    expect(save).toHaveProperty("disabled", false);
    await act(async () => click("Save insight"));
    await screen.findByText("Insight saved.");
    expect(pickerWrites()).toHaveLength(1);
    expect(JSON.parse(pickerWrites()[0][1].body).sources).toEqual([
      { evidenceId: pickerOld.id, revision: 3 },
    ]);
  },
);
