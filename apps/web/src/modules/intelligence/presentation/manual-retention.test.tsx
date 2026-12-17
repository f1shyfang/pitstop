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
  transport: vi.fn(),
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
  // Preserve the parent's controlled transport assertions while adapting the
  // real mounted insight collection query to its new page envelope.
  h.request.mockImplementation(async (path, init) => {
    const history = !init?.method && path.includes("/insights?");
    const value = await h.transport(history ? path.split("?")[0] : path, init);
    if (history && Array.isArray(value))
      return {
        items: value.filter(
          (item) =>
            item.kind ===
            new URL(path, "https://local.test").searchParams.get("view"),
        ),
        nextCursor: null,
      };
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

import { type ReactNode, useState } from "react";
import { ManualEvidenceClient } from "./manual-evidence";
import { ManualExpiryScope, useManualExpiry } from "./manual-expiry";

function Pair({ children }: { children?: ReactNode }) {
  const [invalid, setInvalid] = useState(0),
    [generation, setGeneration] = useState(0),
    [pending, setPending] = useState(false);
  const [id, setId] = useState<string | undefined>();
  return (
    <ManualExpiryScope>
      {children}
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
    h.transport.mockImplementation(async (path) => {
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
  h.transport.mockImplementation(async (path, init) => {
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
    h.transport.mockImplementation(async (path) => {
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

it("retires unverified insight summaries when a sibling discovers source expiry before opening detail", async () => {
  let due = false;
  h.transport.mockImplementation(async (path) => {
    if (path.endsWith("/capabilities")) return { research: { privacy: true } };
    if (path.endsWith("/insights"))
      return [
        due
          ? {
              ...insight,
              title: "Expired insight",
              body: "",
              sources: [],
              expired: true,
            }
          : insight,
      ];
    if (path.endsWith(`/insights/${insight.id}`)) return insight;
    if (path.endsWith(`/evidence/${evidence.id}`))
      return due ? expired : healthy;
    return { items: [healthy], nextCursor: null };
  });
  render(<Pair />);
  await screen.findByText(insight.title);
  await screen.findByText(healthy.excerpt);
  due = true;
  await act(async () => click("Correct evidence"));
  await screen.findByText("This source is no longer available for correction.");
  expect(screen.queryByText(insight.title)).toBeNull();
  expect(h.request.mock.calls.some(([, init]) => init?.method)).toBe(false);
});

it("retires an older-page snapshot on sibling expiry until a fresh scoped history fetch", async () => {
  let due = false;
  let releaseOlder!: (value: unknown) => void;
  let releaseFresh: ((value: unknown) => void) | undefined;
  const old = {
    ...insight,
    id: "33333333-3333-4333-8333-333333333333",
    title: "Late private older summary",
  };
  h.request.mockImplementation(async (path, init) => {
    if (init?.method) throw Error("No write expected");
    if (path.endsWith("/capabilities")) return { research: { privacy: true } };
    if (path.includes("/insights?")) {
      if (path.includes("cursor="))
        return new Promise((resolve) => {
          releaseOlder = resolve;
        });
      if (due)
        return new Promise((resolve) => {
          releaseFresh = resolve;
        });
      return { items: [insight], nextCursor: "old-cursor" };
    }
    if (path.endsWith(`/evidence/${evidence.id}`))
      return due ? expired : healthy;
    return { items: [healthy], nextCursor: null };
  });
  render(<Pair />);
  await screen.findByText(insight.title);
  await screen.findByText(healthy.excerpt);
  click("Load older insights");
  due = true;
  await act(async () => click("Correct evidence"));
  await screen.findByText("This source is no longer available for correction.");
  expect(screen.queryByText(insight.title)).toBeNull();
  await act(async () =>
    releaseOlder({ items: [old], nextCursor: "next-old-cursor" }),
  );
  expect(screen.queryByText(old.title)).toBeNull();
  expect(
    screen.queryByRole("button", { name: "Load older insights" }),
  ).toBeNull();
  if (!releaseFresh) await act(async () => click("Refresh insights"));
  if (!releaseFresh) throw Error("Expected fresh history read");
  await act(async () =>
    releaseFresh?.({
      items: [
        {
          ...insight,
          expired: true,
          title: "Expired insight",
          body: "",
          sources: [],
        },
      ],
      nextCursor: "fresh-cursor",
    }),
  );
  await screen.findByText("Expired insight");
  expect(
    screen.getByRole("button", { name: "Load older insights" }),
  ).toHaveProperty("disabled", false);
  expect(h.request.mock.calls.some(([, init]) => init?.method)).toBe(false);
});

it("retains an unrelated healthy editor while a newly expired sibling source retires summaries", async () => {
  const other = {
    ...healthy,
    id: "44444444-4444-4444-8444-444444444444",
    excerpt: "Healthy independent source",
  };
  const separate = {
    ...insight,
    sources: [{ evidence_id: other.id, revision: other.current_revision }],
  };
  let due = false;
  h.transport.mockImplementation(async (path) => {
    if (path.endsWith("/capabilities")) return { research: { privacy: true } };
    if (path.endsWith("/insights")) return [separate];
    if (path.endsWith(`/insights/${insight.id}`)) return separate;
    if (path.endsWith(`/evidence/${other.id}`)) return other;
    if (path.endsWith(`/evidence/${evidence.id}`))
      return due ? expired : healthy;
    if (path.endsWith("/evidence")) return [due ? expired : healthy, other];
    return { items: [healthy], nextCursor: null };
  });
  render(<Pair />);
  await screen.findByText(insight.title);
  click("Open insight");
  await screen.findByText(insight.body);
  click("Edit insight");
  await screen.findByLabelText("Insight body");
  due = true;
  await act(async () => click("Correct evidence"));
  await screen.findByText("This source is no longer available for correction.");
  expect(screen.getByLabelText("Insight body")).toHaveProperty(
    "value",
    insight.body,
  );
  expect(screen.getByLabelText("Insight title")).toHaveProperty(
    "value",
    insight.title,
  );
  expect(screen.getByRole("button", { name: "Save insight" })).toHaveProperty(
    "disabled",
    false,
  );
  expect(h.request.mock.calls.some(([, init]) => init?.method)).toBe(false);
});

// These parent regression fixtures see the actual scoped history query. Keep
// their captured array snapshots, then expose the real page envelope after
// transport settlement, including deliberately held old responses.
function parentHistoryTransport(
  implementation: (path: string, init?: RequestInit) => Promise<unknown>,
) {
  h.request.mockImplementation(async (path, init) => {
    const value = await implementation(path, init);
    return !init?.method && path.includes("/insights?") && Array.isArray(value)
      ? { items: value, nextCursor: null }
      : value;
  });
}

it.each([
  "list only",
  "held first page",
  "closed detail",
  "held refresh",
  "open detail",
] as const)(
  "withholds an expired title when evidence outdates the insight list with %s",
  async (scenario) => {
    const { sources: _, ...summary } = insight;
    let due = false;
    let reads = 0;
    let release: (() => void) | undefined;
    parentHistoryTransport(async (path) => {
      if (path.endsWith("/capabilities"))
        return { research: { privacy: true } };
      if (path.includes("/insights?view=customer&limit=25")) {
        reads++;
        if (
          (reads === 1 && scenario === "held first page") ||
          (reads === 2 && scenario === "held refresh")
        )
          return new Promise((resolve) => {
            release = () => resolve([summary]);
          });
        if (due)
          return [
            {
              ...summary,
              title: "Expired insight",
              body: "",
              expired: true,
              sources: [],
            },
          ];
        return [summary];
      }
      if (path.endsWith("/insights/" + insight.id)) return insight;
      if (path.endsWith("/evidence/" + evidence.id))
        return due ? expired : healthy;
      return { items: [due ? expired : healthy], nextCursor: null };
    });
    render(<Pair />);
    await screen.findByText(healthy.excerpt);
    if (scenario !== "held first page") await screen.findByText(insight.title);
    if (scenario === "closed detail" || scenario === "open detail") {
      await act(async () => {
        click("Open insight");
      });
      await screen.findByText(insight.body);
      if (scenario === "closed detail") click("Close insight");
    }
    if (scenario === "held refresh")
      await act(async () => {
        click("Refresh insights");
      });
    due = true;
    await act(async () => {
      click("Correct evidence");
    });
    expect(screen.queryByText(healthy.excerpt)).toBeNull();
    if (scenario.startsWith("held")) {
      if (!release) throw Error("Expected held older list");
      await act(async () => {
        release?.();
      });
    }
    expect(h.request.mock.calls.some(([, init]) => init?.method)).toBe(false);
    expect(screen.queryByText(insight.body)).toBeNull();
    expect(screen.queryByText(insight.title)).toBeNull();
    expect(reads).toBeLessThan(6);
  },
);

it.each(["Edit insight", "Refresh insights", "Open insight"] as const)(
  "withdraws the proved-expired source while a second citation remains in flight during %s",
  async (action) => {
    const other = {
      ...healthy,
      id: "33333333-3333-4333-8333-333333333333",
      excerpt: "Other source",
    };
    const { sources, ...summary } = insight;
    const record = {
      ...summary,
      sources: [...sources, { evidence_id: other.id, revision: 3 }],
    };
    let due = false;
    let expiredRead = false;
    let release: (() => void) | undefined;
    parentHistoryTransport(async (path) => {
      if (path.endsWith("/capabilities"))
        return { research: { privacy: true } };
      if (path.includes("/insights?view=customer&limit=25")) return [summary];
      if (path.endsWith("/insights/" + insight.id)) return record;
      if (path.endsWith("/evidence/" + healthy.id)) {
        if (due) expiredRead = true;
        return due ? expired : healthy;
      }
      if (path.endsWith("/evidence/" + other.id)) {
        if (due)
          return new Promise((resolve) => {
            release = () => resolve(other);
          });
        return other;
      }
      if (path.endsWith("/evidence")) return [healthy, other];
      return { items: [healthy], nextCursor: null };
    });
    render(<Pair />);
    await screen.findByText(healthy.excerpt);
    await screen.findByText(insight.title);
    if (action !== "Open insight") {
      await act(async () => {
        click("Open insight");
      });
      await screen.findByText(insight.body);
    }
    due = true;
    await act(async () => {
      click(action);
    });
    expect(expiredRead).toBe(true);
    const linkVisible = !!document.querySelector(
      'a[href="https://example.test/source"]',
    );
    const bodyVisible = !!screen.queryByText(insight.body);
    const titleVisible = screen.queryAllByText(insight.title).length > 0;
    await act(async () => {
      release?.();
    });
    expect(screen.queryByText(insight.body)).toBeNull();
    expect(screen.queryByText(healthy.excerpt)).toBeNull();
    expect(h.request.mock.calls.some(([, init]) => init?.method)).toBe(false);
    expect({ linkVisible, bodyVisible, titleVisible }).toEqual({
      linkVisible: false,
      bodyVisible: false,
      titleVisible: false,
    });
  },
);

it.each(["evidence", "insight"] as const)(
  "retires the current %s editor after an expired list even if capability discovery is still waiting",
  async (panel) => {
    let due = false;
    let expiredListRead = false;
    const waits: (() => void)[] = [];
    const { sources: _, ...summary } = insight;
    parentHistoryTransport(async (path) => {
      if (path.endsWith("/capabilities")) {
        if (due)
          return new Promise((resolve) => {
            waits.push(() => resolve({ research: { privacy: true } }));
          });
        return { research: { privacy: true } };
      }
      if (path.includes("/insights?view=customer&limit=25")) {
        if (due && panel === "insight") expiredListRead = true;
        return due
          ? [
              {
                ...summary,
                title: "Expired insight",
                body: "",
                expired: true,
                sources: [],
              },
            ]
          : [summary];
      }
      if (path.endsWith("/insights/" + insight.id)) return insight;
      if (path.endsWith("/evidence/" + healthy.id))
        return due ? expired : healthy;
      if (path.endsWith("/evidence")) return [due ? expired : healthy];
      if (due && panel === "evidence") expiredListRead = true;
      return { items: [due ? expired : healthy], nextCursor: null };
    });
    render(<Pair />);
    await screen.findByText(healthy.excerpt);
    await screen.findByText(insight.title);
    if (panel === "insight") {
      await act(async () => {
        click("Open insight");
      });
      await screen.findByText(insight.body);
      await act(async () => {
        click("Edit insight");
      });
    } else {
      await act(async () => {
        click("Correct evidence");
      });
    }
    const privateText = panel === "insight" ? insight.body : healthy.excerpt;
    expect(screen.queryByDisplayValue(privateText)).toBeTruthy();
    due = true;
    await act(async () => {
      click(panel === "insight" ? "Refresh insights" : "Refresh evidence");
    });
    expect(expiredListRead).toBe(true);
    const exposed = !!screen.queryByDisplayValue(privateText);
    await act(async () => {
      for (const release of waits) release();
    });
    expect(screen.queryByDisplayValue(privateText)).toBeNull();
    expect(exposed).toBe(false);
  },
);

it("does not restore an old list from command readback after a newly proved expiry", async () => {
  const { sources: _, ...summary } = insight;
  let held: (() => void) | undefined;
  let saved = false;
  parentHistoryTransport(async (path, init) => {
    if (init?.method) {
      saved = true;
      return { id: insight.id };
    }
    if (path.endsWith("/capabilities")) return { research: { privacy: true } };
    if (path.includes("/insights?view=customer&limit=25")) {
      if (saved)
        return new Promise((resolve) => {
          held = () => resolve([summary]);
        });
      return [summary];
    }
    if (path.endsWith("/insights/" + insight.id)) return insight;
    if (path.endsWith("/evidence/" + healthy.id))
      return saved ? expired : healthy;
    return { items: [healthy], nextCursor: null };
  });
  render(<Pair />);
  await screen.findByText(insight.title);
  await act(async () => {
    click("Open insight");
  });
  await screen.findByText(insight.body);
  click("Accept insight");
  await act(async () => {
    click("Confirm acceptance");
  });
  if (!held) throw Error("Expected a held post-command list");
  await act(async () => {
    click("Correct evidence");
  });
  expect(screen.queryByText(healthy.excerpt)).toBeNull();
  await act(async () => {
    held?.();
  });
  expect(screen.queryByText(insight.title)).toBeNull();
  expect(h.request.mock.calls.filter(([, init]) => init?.method)).toHaveLength(
    1,
  );
});

it("retires history continuation when its own citation picker discovers an unselected expired source", async () => {
  h.request.mockImplementation(async (path) => {
    if (path.endsWith("/capabilities")) return { research: { privacy: true } };
    if (path.includes("/insights?"))
      return { items: [insight], nextCursor: "stale-picker-cursor" };
    if (path.endsWith("/evidence")) return [expired];
    return [];
  });
  render(<ManualInsightsClient />);
  await screen.findByText(insight.title);
  expect(
    screen.getByRole("button", { name: "Load older insights" }),
  ).toBeTruthy();
  click("Add customer insight");
  await screen.findByLabelText("Insight title");
  click("Close insight");
  expect(
    screen.queryByRole("button", { name: "Load older insights" }),
  ).toBeNull();
  expect(screen.queryByText(insight.title)).toBeNull();
  expect(h.request.mock.calls.some(([path]) => path.includes("cursor="))).toBe(
    false,
  );
  expect(h.request.mock.calls.some(([, init]) => init?.method)).toBe(false);
});

it("does not restore a stale continuation from busy command readback after newly proved expiry", async () => {
  const { sources: _, ...summary } = insight;
  let saved = false;
  let release!: (value: unknown) => void;
  h.request.mockImplementation(async (path, init) => {
    if (init?.method) {
      saved = true;
      return { id: insight.id };
    }
    if (path.endsWith("/capabilities")) return { research: { privacy: true } };
    if (path.includes("/insights?")) {
      if (saved)
        return new Promise((resolve) => {
          release = resolve;
        });
      return { items: [summary], nextCursor: "before-command-cursor" };
    }
    if (path.endsWith(`/insights/${insight.id}`)) return insight;
    if (path.endsWith(`/evidence/${evidence.id}`))
      return saved ? expired : healthy;
    return { items: [healthy], nextCursor: null };
  });
  render(<Pair />);
  await screen.findByText(insight.title);
  click("Open insight");
  await screen.findByText(insight.body);
  click("Accept insight");
  await act(async () => click("Confirm acceptance"));
  if (!release) throw Error("Expected held command readback");
  await act(async () => click("Correct evidence"));
  await act(async () =>
    release({ items: [summary], nextCursor: "stale-after-expiry-cursor" }),
  );
  expect(screen.queryByText(insight.title)).toBeNull();
  expect(
    screen.queryByRole("button", { name: "Load older insights" }),
  ).toBeNull();
  expect(h.request.mock.calls.filter(([, init]) => init?.method)).toHaveLength(
    1,
  );
});

it.each([
  "edit discovers expiry",
  "sibling discovers expiry",
  "sibling while another list is held",
  "repeat expiry",
] as const)(
  "retains a healthy insight and local edits after unrelated %s",
  async (scenario) => {
    const other = {
      ...healthy,
      id: "33333333-3333-4333-8333-333333333333",
      excerpt: "Other source",
    };
    const otherExpired = { ...expired, id: other.id };
    const { sources: _, ...summary } = insight;
    let due = false;
    let held: (() => void) | undefined;
    let lists = 0;
    h.transport.mockImplementation(async (path, init) => {
      if (init?.method) throw Error("Unexpected mutation");
      if (path.endsWith("/capabilities"))
        return { research: { privacy: true } };
      if (path.endsWith("/insights")) {
        lists++;
        if (lists === 2 && scenario === "sibling while another list is held")
          return new Promise((resolve) => {
            held = () => resolve([summary]);
          });
        return [summary];
      }
      if (path.endsWith("/insights/" + insight.id)) return insight;
      if (path.endsWith("/evidence/" + healthy.id)) return healthy;
      if (path.endsWith("/evidence/" + other.id))
        return due ? otherExpired : other;
      if (path.endsWith("/evidence"))
        return [healthy, due ? otherExpired : other];
      return { items: [due ? otherExpired : other, healthy], nextCursor: null };
    });
    render(<Pair />);
    await screen.findByText(other.excerpt);
    await screen.findByText(insight.title);
    await act(async () => {
      click("Open insight");
    });
    await screen.findByText(insight.body);
    if (scenario === "edit discovers expiry") due = true;
    await act(async () => {
      click("Edit insight");
    });
    const body = await screen.findByDisplayValue(insight.body);
    if (scenario === "edit discovers expiry") {
      await act(async () => {
        click("Close insight");
      });
      expect(screen.queryByText("No recent customer insights.")).toBeNull();
      expect(screen.queryByText(insight.title)).toBeNull();
      expect(
        screen.getByText(/Some insights are hidden because evidence expired/),
      ).toBeTruthy();
      await act(async () => {
        click("Refresh insights");
      });
      expect(screen.queryByText(insight.title)).toBeTruthy();
      expect(
        h.request.mock.calls.filter(([, init]) => init?.method),
      ).toHaveLength(0);
      expect(
        screen.queryByText(/Some insights are hidden because evidence expired/),
      ).toBeNull();
      return;
    }
    fireEvent.change(body, { target: { value: "My edited healthy draft" } });
    if (scenario === "sibling while another list is held")
      await act(async () => {
        click("Refresh insights");
      });
    due = true;
    await act(async () => {
      fireEvent.click(
        screen.getAllByRole("button", { name: "Correct evidence" })[0],
      );
    });
    if (scenario === "repeat expiry")
      await act(async () => {
        click("Refresh evidence");
      });
    if (scenario === "sibling while another list is held") {
      if (!held) throw Error("Missing expected list");
      await act(async () => {
        held?.();
      });
    }
    expect(screen.queryByDisplayValue("My edited healthy draft")).toBeTruthy();
    expect(screen.queryByText(other.excerpt)).toBeNull();
    expect(screen.queryByText(insight.title)).toBeTruthy();
    expect(
      h.request.mock.calls.filter(([, init]) => init?.method),
    ).toHaveLength(0);
    expect(lists).toBeLessThan(5);
  },
);

import { ApiError as PickerApiError } from "@/lib/client/api-fetch";

it.each(["removed", "expired", "temporary"] as const)(
  "picker current read of an unselected %s source reconciles paired content without discarding unrelated draft",
  async (state) => {
    let rechecked = false;
    const manual = { ...healthy, captured_at: "2026-12-16T15:00:00Z" };
    const privateTitle = "Previous title derived from customer evidence";
    h.transport.mockImplementation(async (path, init) => {
      if (init?.method) throw Error("unexpected write");
      if (path.endsWith("/capabilities"))
        return { research: { privacy: true, manualTrends: false } };
      if (path.endsWith("/insights"))
        return rechecked && state === "removed"
          ? []
          : [{ ...insight, title: privateTitle }];
      if (path.includes("/evidence?view=manual"))
        return {
          items: rechecked && state === "removed" ? [] : [manual],
          nextCursor: null,
        };
      if (path.endsWith("/evidence/" + manual.id)) {
        rechecked = true;
        if (state === "removed")
          throw new PickerApiError("NOT_FOUND", "Not found", 404);
        if (state === "temporary")
          throw new PickerApiError("PROVIDER_UNAVAILABLE", "Unavailable", 503);
        return { ...manual, expired: true, excerpt: "", reference_url: null };
      }
      return [manual];
    });
    render(<Pair />);
    await screen.findByText(privateTitle);
    await screen.findByText(manual.excerpt);
    click("Add customer insight");
    await screen.findByLabelText("Insight title");
    fireEvent.change(screen.getByLabelText("Insight title"), {
      target: { value: "Unrelated retained draft" },
    });
    click("Browse manual customer history");
    await screen.findByRole("button", { name: "Review source" });
    await act(async () => click("Review source"));
    expect(rechecked).toBe(true);
    expect(
      screen.queryByRole("button", { name: /Select reviewed/ }),
    ).toBeNull();
    expect(screen.getByLabelText("Insight title")).toHaveProperty(
      "value",
      "Unrelated retained draft",
    );
    expect(
      h.request.mock.calls.filter(([, init]) => init?.method),
    ).toHaveLength(0);
    if (state === "temporary") {
      expect(screen.getByText(privateTitle)).toBeTruthy();
      expect(screen.getByText(manual.excerpt)).toBeTruthy();
    } else {
      expect.soft(screen.queryByText(privateTitle)).toBeNull();
      expect.soft(screen.queryByText(manual.excerpt)).toBeNull();
      expect
        .soft(document.querySelector('a[href="https://example.test/source"]'))
        .toBeNull();
    }
  },
);

function RemovalSignal() {
  const scope = useManualExpiry();
  return (
    <button
      type="button"
      onClick={() => scope?.reportRemoved("evidence", [healthy.id])}
    >
      Observe removed source
    </button>
  );
}
it("preserves an unrelated exact uncertain command when a removed source retires private summaries", async () => {
  const other = {
    ...healthy,
    id: "44444444-4444-4444-8444-444444444444",
    excerpt: "Healthy independent source",
  };
  const writes: RequestInit[] = [];
  let removed = false;
  const saved = {
    ...insight,
    sources: [{ evidence_id: other.id, revision: other.current_revision }],
  };
  h.transport.mockImplementation(async (path, init) => {
    if (init?.method) {
      writes.push(init);
      if (writes.length === 1)
        throw new PickerApiError("INTERNAL_ERROR", "Lost reply", 503);
      return saved;
    }
    if (path.endsWith("/capabilities")) return { research: { privacy: true } };
    if (path.endsWith("/insights")) return removed ? [] : [insight];
    if (path.endsWith(`/evidence/${other.id}`)) return other;
    if (path.endsWith("/evidence")) return [healthy, other];
    return { items: [healthy, other], nextCursor: null };
  });
  render(
    <Pair>
      <RemovalSignal />
    </Pair>,
  );
  await screen.findByText(insight.title);
  click("Add customer insight");
  await screen.findByLabelText("Insight title");
  fireEvent.change(screen.getByLabelText("Insight title"), {
    target: { value: "Unrelated exact draft" },
  });
  fireEvent.change(screen.getByLabelText("Insight body"), {
    target: { value: "Retained interpretation" },
  });
  fireEvent.click(screen.getByLabelText(/Healthy independent source/));
  click("Save insight");
  await screen.findByRole("button", { name: "Retry exact command" });
  const original = writes[0];
  removed = true;
  await act(async () => click("Observe removed source"));
  expect(screen.getByLabelText("Insight title")).toHaveProperty(
    "value",
    "Unrelated exact draft",
  );
  expect(writes).toHaveLength(1);
  click("Retry exact command");
  await screen.findByText("Insight saved.");
  expect(writes).toHaveLength(2);
  expect(writes[1]).toEqual(original);
});
it("never restores a removed sibling excerpt or href from a held same-scope evidence page", async () => {
  let held = false;
  let finish!: (value: unknown) => void;
  h.transport.mockImplementation(async (path, init) => {
    if (init?.method) throw Error("Unexpected write");
    if (path.endsWith("/capabilities")) return { research: { privacy: true } };
    if (path.endsWith("/insights")) return [insight];
    if (path.includes("/evidence?view=manual"))
      return held && path.includes("cursor=")
        ? new Promise((resolve) => {
            finish = resolve;
          })
        : { items: [healthy], nextCursor: "older" };
    if (path.endsWith(`/evidence/${healthy.id}`))
      throw new PickerApiError("NOT_FOUND", "Not found", 404);
    return [healthy];
  });
  render(<Pair />);
  await screen.findByText(insight.title);
  await screen.findByText(healthy.excerpt);
  click("Add customer insight");
  await screen.findByLabelText("Insight title");
  fireEvent.change(screen.getByLabelText("Insight title"), {
    target: { value: "Keep my healthy local draft" },
  });
  click("Browse manual customer history");
  await screen.findByRole("button", { name: "Review source" });
  held = true;
  await act(async () => click("Load older evidence"));
  await act(async () => click("Review source"));
  expect(screen.queryByText(insight.title)).toBeNull();
  expect(screen.queryByText(healthy.excerpt)).toBeNull();
  await act(async () => finish({ items: [healthy], nextCursor: null }));
  expect(screen.queryByText(insight.title)).toBeNull();
  expect(screen.queryByText(healthy.excerpt)).toBeNull();
  expect(
    document.querySelector('a[href="https://example.test/source"]'),
  ).toBeNull();
  expect(screen.getByLabelText("Insight title")).toHaveProperty(
    "value",
    "Keep my healthy local draft",
  );
});
it("retires an outstanding sibling detail selection after a verified source removal", async () => {
  let detailReads = 0;
  let finish!: (value: unknown) => void;
  h.transport.mockImplementation(async (path, init) => {
    if (init?.method) throw Error("Unexpected write");
    if (path.endsWith("/capabilities")) return { research: { privacy: true } };
    if (path.endsWith("/insights")) return [insight];
    if (path.endsWith(`/evidence/${healthy.id}`)) {
      detailReads++;
      if (detailReads === 1)
        return new Promise((resolve) => {
          finish = resolve;
        });
      throw new PickerApiError("NOT_FOUND", "Not found", 404);
    }
    if (path.includes("/evidence?view=manual"))
      return { items: [healthy], nextCursor: null };
    return [healthy];
  });
  render(<Pair />);
  await screen.findByText(insight.title);
  await screen.findByText(healthy.excerpt);
  click("Add customer insight");
  await screen.findByLabelText("Insight title");
  fireEvent.change(screen.getByLabelText("Insight title"), {
    target: { value: "Unrelated healthy editor" },
  });
  click("Browse manual customer history");
  await screen.findByRole("button", { name: "Review source" });
  click("Correct evidence");
  await act(async () => click("Review source"));
  expect(detailReads).toBe(2);
  expect(screen.queryByText(healthy.excerpt)).toBeNull();
  await act(async () => finish(healthy));
  expect(screen.queryByText(healthy.excerpt)).toBeNull();
  expect(
    document.querySelector('a[href="https://example.test/source"]'),
  ).toBeNull();
  expect(screen.getByLabelText("Insight title")).toHaveProperty(
    "value",
    "Unrelated healthy editor",
  );
  expect(h.request.mock.calls.some(([, init]) => init?.method)).toBe(false);
});
