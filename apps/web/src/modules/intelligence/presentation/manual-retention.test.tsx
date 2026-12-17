// @vitest-environment jsdom
import {
  act,
  cleanup,
  fireEvent,
  render,
  screen,
} from "@testing-library/react";
import { afterEach, beforeEach, expect, it, vi } from "vitest";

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
  h.request.mockImplementation(async (path, init) => {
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

import { useState } from "react";
import { ManualEvidenceClient } from "./manual-evidence";
import { ManualExpiryScope } from "./manual-expiry";

function Pair() {
  const [invalid, setInvalid] = useState(0),
    [generation, setGeneration] = useState(0),
    [pending, setPending] = useState(false);
  const [id, setId] = useState<string | undefined>();
  return (
    <ManualExpiryScope>
      <ManualEvidenceClient
        invalidation={invalid}
        onChanged={(id) => {
          setGeneration((v) => v + 1);
          setId(id);
        }}
        onPendingChange={setPending}
      />
      <ManualInsightsClient
        onRedacted={() => setInvalid((v) => v + 1)}
        evidenceGeneration={generation}
        evidencePending={pending}
        redactedEvidenceId={id}
      />
    </ManualExpiryScope>
  );
}
it.each(["Refresh insights", "Correct evidence", "Refresh evidence"])(
  "when %s proves cited source expired, sibling doesn't continue to display its content",
  async (action) => {
    const full = {
      ...evidence,
      sourceClass: "manual_observation",
      reference_url: "https://example.test/source",
      observed_at: null,
      captured_at: "2025-12-13T00:00:00Z",
      version: 3,
      provider: null,
      provider_version: null,
    };
    let due = false;
    h.request.mockImplementation(async (path) => {
      const row = due
        ? { ...full, excerpt: "", reference_url: null, expired: true }
        : full;
      const saved = due
        ? { ...insight, title: "", body: "", sources: [], expired: true }
        : insight;
      if (path.endsWith("/capabilities"))
        return { research: { privacy: true, manualTrends: false } };
      if (path.endsWith("/insights")) return [saved];
      if (path.endsWith("/insights/" + insight.id)) return saved;
      if (path.endsWith("/evidence/" + evidence.id)) return row;
      if (path.includes("?view=manual"))
        return { items: [row], nextCursor: null };
      return [row];
    });
    render(<Pair />);
    await screen.findByText(insight.title);
    await screen.findByText(full.excerpt);
    await act(async () => {
      click("Open insight");
    });
    await screen.findByText(insight.body);
    due = true;
    const count = h.request.mock.calls.length;
    await act(async () => {
      click(action);
    });
    const link = !!document.querySelector(
        'a[href="https://example.test/source"]',
      ),
      body = !!screen.queryByText(insight.body);
    const calls = h.request.mock.calls.slice(count).map(([path]) => path);
    expect(calls.length).toBeLessThan(16);
    expect(calls.some((p) => p.includes("/evidence"))).toBe(true);
    expect(link).toBe(false);
    expect(body).toBe(false);
    expect(
      h.request.mock.calls.filter(([, init]) => init?.method),
    ).toHaveLength(0);
  },
);

const healthy = {
  ...evidence,
  sourceClass: "manual_observation",
  reference_url: "https://example.test/source",
  observed_at: null,
  captured_at: "2025-12-13T00:00:00Z",
  version: 3,
  provider: null,
  provider_version: null,
};
const expired = { ...healthy, excerpt: "", reference_url: null, expired: true };
it("keeps an uncertain acceptance retry exact when the evidence panel learns of expiry", async () => {
  const writes: RequestInit[] = [];
  let due = false;
  h.request.mockImplementation(async (path, init) => {
    if (init?.method) {
      writes.push(init);
      if (writes.length === 1) throw Error("reply lost");
      return { expired: true };
    }
    if (path.endsWith("/capabilities")) return { research: { privacy: true } };
    if (path.endsWith("/insights"))
      return due
        ? [
            {
              ...insight,
              title: "Expired insight",
              body: "",
              sources: [],
              expired: true,
            },
          ]
        : [insight];
    if (path.endsWith("/insights/" + insight.id)) return insight;
    if (path.endsWith("/evidence/" + evidence.id))
      return due ? expired : healthy;
    return { items: [healthy], nextCursor: null };
  });
  render(<Pair />);
  await screen.findByText(insight.title);
  await act(async () => {
    click("Open insight");
  });
  await screen.findByText(insight.body);
  click("Accept insight");
  click("Confirm acceptance");
  await screen.findByRole("button", { name: "Retry exact command" });
  due = true;
  await act(async () => {
    click("Correct evidence");
  });
  expect(screen.queryByText(insight.body)).toBeNull();
  expect(screen.queryByText(insight.title)).toBeNull();
  expect(writes).toHaveLength(1);
  await act(async () => {
    click("Retry exact command");
  });
  expect(writes).toHaveLength(2);
  expect(writes[1].body).toBe(writes[0].body);
  expect(writes[1].headers).toEqual(writes[0].headers);
  expect(screen.queryByText(insight.body)).toBeNull();
});
it.each(["older", "offline"])(
  "keeps a held citation result from reopening expired text after an %s reply",
  async (mode) => {
    let held: (() => void) | undefined;
    h.request.mockImplementation(async (path) => {
      if (path.endsWith("/capabilities"))
        return { research: { privacy: true } };
      if (path.endsWith("/insights")) return [insight];
      if (path.endsWith("/insights/" + insight.id)) return insight;
      if (path.endsWith("/evidence/" + evidence.id)) {
        if (held) return expired;
        return new Promise((resolve, reject) => {
          held = () =>
            mode === "older" ? resolve(healthy) : reject(Error("offline"));
        });
      }
      return { items: [healthy], nextCursor: null };
    });
    render(<Pair />);
    await screen.findByText(insight.title);
    await act(async () => {
      click("Open insight");
    });
    if (!held) throw Error("Expected held citation check");
    await act(async () => {
      click("Correct evidence");
    });
    expect(screen.queryByText(healthy.excerpt)).toBeNull();
    await act(async () => {
      held?.();
    });
    expect(screen.queryByText(insight.body)).toBeNull();
    expect(screen.queryByText(insight.title)).toBeNull();
    expect(h.request.mock.calls.some(([, init]) => init?.method)).toBe(false);
  },
);
