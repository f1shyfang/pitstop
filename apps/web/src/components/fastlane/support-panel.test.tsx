// @vitest-environment jsdom

import {
  cleanup,
  fireEvent,
  render,
  screen,
  waitFor,
} from "@testing-library/react";
import * as React from "react";
import { afterEach, describe, expect, it, vi } from "vitest";
import { SupportPanel } from "./support-panel";

type ScopeState = {
  status: string;
  actor: { id: string } | null;
  selectedWorkspace: { id: string } | null;
  generation: number;
  refresh: () => void;
  current: () => ScopeState;
};

const fixture = vi.hoisted(() => {
  let currentScope: ScopeState;
  const initial: ScopeState = {
    status: "ready",
    actor: { id: "actor-a" },
    selectedWorkspace: { id: "workspace-a" },
    generation: 1,
    refresh: vi.fn(),
    current: () => currentScope,
  };
  currentScope = initial;
  return {
    state: initial,
    authoritative: () => currentScope,
    setCurrent: (next: ScopeState) => {
      currentScope = next;
    },
  };
});

vi.mock("@/components/providers/workspace-provider", () => ({
  useWorkspace: () => fixture.state,
}));
vi.mock("next/link", () => ({
  default: ({
    href,
    children,
    ...props
  }: React.AnchorHTMLAttributes<HTMLAnchorElement>) =>
    React.createElement("a", { href, ...props }, children),
}));

function scope(
  actorId = "actor-a",
  workspaceId = "workspace-a",
  generation = 1,
  status = "ready",
): ScopeState {
  return {
    status,
    actor: status === "ready" ? { id: actorId } : null,
    selectedWorkspace: status === "ready" ? { id: workspaceId } : null,
    generation,
    refresh: vi.fn(),
    current: () => fixture.authoritative(),
  };
}

const keyA = "slowlane:feedback-drafts:v1:actor-a:workspace-a";
const legacyKey = "fastlane:feedbackDrafts";

function envelope(drafts: unknown[], version = 1) {
  return JSON.stringify({ version, drafts });
}

function draft(
  id: string,
  text = "Saved note",
  kind = "Bug",
  updatedAt = "2026-10-29T12:00:00.000Z",
) {
  return { id, kind, text, updatedAt };
}

afterEach(() => {
  cleanup();
  localStorage.clear();
  fixture.state = scope();
  fixture.setCurrent(fixture.state);
  vi.restoreAllMocks();
  vi.unstubAllGlobals();
});

describe("Support panel", () => {
  it("keeps accurate contact links and opens static changelog details without navigation", async () => {
    const fetchSpy = vi.fn();
    vi.stubGlobal("fetch", fetchSpy);
    render(<SupportPanel notify={vi.fn()} />);
    expect(
      screen
        .getByRole("link", { name: "Open support Discord" })
        .getAttribute("href"),
    ).toBe("https://discord.gg/aaAQ9VzQ6j");
    expect(
      screen.getByRole("link", { name: "Draft an email" }).getAttribute("href"),
    ).toBe("mailto:hello@usefastlane.ai");
    expect(screen.getByText("hello@usefastlane.ai")).toBeTruthy();
    expect(screen.queryByText(/fastest|same inbox|delivered/i)).toBeNull();

    fireEvent.click(screen.getByRole("button", { name: "Changelog" }));
    expect(screen.getByText("Welcome to the new Pitstop")).toBeTruthy();
    expect(screen.queryByRole("link", { name: /Read what.s new/i })).toBeNull();
    const summary = screen.getByText("Read details");
    fireEvent.click(summary);
    expect(
      screen.getByText(/Available actions depend on each section/),
    ).toBeTruthy();
    expect(fetchSpy).not.toHaveBeenCalled();
  });

  it("saves, restores, edits the same draft, cancels edits and persists removal", async () => {
    const notify = vi.fn();
    const fetchSpy = vi.fn();
    vi.stubGlobal("fetch", fetchSpy);
    localStorage.setItem(legacyKey, "legacy-content-must-stay");
    const view = render(<SupportPanel notify={notify} />);
    const editor = await screen.findByLabelText("Feedback draft");
    fireEvent.click(screen.getByRole("button", { name: "Idea" }));
    fireEvent.change(editor, {
      target: { value: "<script>local text only</script>" },
    });
    fireEvent.click(screen.getByRole("button", { name: "Save draft" }));
    const savedText = "<script>local text only</script>";
    expect(await screen.findByText(savedText)).toBeTruthy();
    expect(notify).toHaveBeenCalledWith(
      "Draft saved on this device. No message sent.",
    );
    expect(screen.queryByRole("script")).toBeNull();
    const first = JSON.parse(localStorage.getItem(keyA) ?? "{}");
    expect(first.version).toBe(1);
    expect(first.drafts).toHaveLength(1);
    const firstId = first.drafts[0].id;
    expect(first.drafts[0].kind).toBe("Idea");
    expect(localStorage.getItem(legacyKey)).toBe("legacy-content-must-stay");

    view.unmount();
    render(<SupportPanel notify={vi.fn()} />);
    expect(await screen.findByText(savedText)).toBeTruthy();
    fireEvent.click(screen.getByRole("button", { name: "Edit draft" }));
    fireEvent.change(screen.getByLabelText("Feedback draft"), {
      target: { value: "Changed but not saved" },
    });
    fireEvent.click(screen.getByRole("button", { name: "Cancel edit" }));
    expect(screen.getByText(savedText)).toBeTruthy();
    expect(JSON.parse(localStorage.getItem(keyA) ?? "{}").drafts[0].text).toBe(
      savedText,
    );

    fireEvent.click(screen.getByRole("button", { name: "Edit draft" }));
    fireEvent.change(screen.getByLabelText("Feedback draft"), {
      target: { value: "Updated saved text" },
    });
    fireEvent.click(screen.getByRole("button", { name: "Save draft" }));
    expect(await screen.findByText("Updated saved text")).toBeTruthy();
    const updated = JSON.parse(localStorage.getItem(keyA) ?? "{}");
    expect(updated.drafts).toHaveLength(1);
    expect(updated.drafts[0].id).toBe(firstId);
    expect(localStorage.getItem(legacyKey)).toBe("legacy-content-must-stay");

    fireEvent.click(screen.getByRole("button", { name: "Remove draft" }));
    await waitFor(() =>
      expect(JSON.parse(localStorage.getItem(keyA) ?? "{}").drafts).toEqual([]),
    );
    expect(fetchSpy).not.toHaveBeenCalled();
  });

  it.each(["loading", "signed_out", "error"])(
    "does not read drafts while scope status is %s",
    (status) => {
      fixture.state = scope("actor-a", "workspace-a", 1, status);
      fixture.setCurrent(fixture.state);
      const getSpy = vi.spyOn(Storage.prototype, "getItem");
      render(<SupportPanel notify={vi.fn()} />);
      expect(getSpy).not.toHaveBeenCalled();
      if (status === "loading") expect(screen.getByRole("status")).toBeTruthy();
      if (status === "signed_out")
        expect(screen.getByRole("link", { name: "Sign in" })).toBeTruthy();
      if (status === "error") expect(screen.getByRole("alert")).toBeTruthy();
    },
  );

  it("does not read drafts without a selected workspace and leaves the legacy key untouched", async () => {
    fixture.state = {
      ...scope(),
      selectedWorkspace: null,
    };
    fixture.setCurrent(fixture.state);
    localStorage.setItem(legacyKey, "legacy-bytes-stay-here");
    const getSpy = vi.spyOn(Storage.prototype, "getItem");
    render(<SupportPanel notify={vi.fn()} />);
    expect(screen.getByRole("link", { name: "Open workspaces" })).toBeTruthy();
    expect(getSpy).not.toHaveBeenCalled();
    expect(localStorage.getItem(legacyKey)).toBe("legacy-bytes-stay-here");
  });

  it("keeps unsaved text and saved bytes when localStorage writes fail", async () => {
    const original = envelope([
      draft("opaque-existing-draft-id", "Existing saved draft"),
    ]);
    localStorage.setItem(keyA, original);
    const notify = vi.fn();
    const view = render(<SupportPanel notify={notify} />);
    const editor = await screen.findByLabelText("Feedback draft");
    expect(await screen.findByText("Existing saved draft")).toBeTruthy();
    fireEvent.change(editor, { target: { value: "Keep this unsaved" } });
    const writeSpy = vi
      .spyOn(Storage.prototype, "setItem")
      .mockImplementation(() => {
        throw new DOMException("Storage full", "QuotaExceededError");
      });
    fireEvent.click(screen.getByRole("button", { name: "Save draft" }));
    expect((await screen.findByRole("alert")).textContent).toContain(
      "Feedback draft changes could not be saved",
    );
    expect(
      (screen.getByLabelText("Feedback draft") as HTMLTextAreaElement).value,
    ).toBe("Keep this unsaved");
    expect(localStorage.getItem(keyA)).toBe(original);
    expect(notify).not.toHaveBeenCalled();
    view.unmount();
    writeSpy.mockRestore();
  });

  it("shows removal storage failures after the editor is closed and allows retry", async () => {
    const original = envelope([
      draft("opaque-existing-draft-id", "Existing saved draft"),
    ]);
    localStorage.setItem(keyA, original);
    const notify = vi.fn();
    render(<SupportPanel notify={notify} />);
    expect(await screen.findByText("Existing saved draft")).toBeTruthy();
    fireEvent.click(screen.getByRole("button", { name: "Cancel" }));
    expect(screen.queryByLabelText("Feedback draft")).toBeNull();

    const originalSetItem = Storage.prototype.setItem;
    const writeSpy = vi
      .spyOn(Storage.prototype, "setItem")
      .mockImplementationOnce(() => {
        throw new DOMException("Storage full", "QuotaExceededError");
      })
      .mockImplementation((key, value) =>
        originalSetItem.call(localStorage, key, value),
      );

    fireEvent.click(screen.getByRole("button", { name: "Remove draft" }));
    expect((await screen.findByRole("alert")).textContent).toContain(
      "Feedback draft changes could not be saved",
    );
    expect(screen.getByText("Existing saved draft")).toBeTruthy();
    expect(localStorage.getItem(keyA)).toBe(original);
    expect(notify).not.toHaveBeenCalled();

    fireEvent.click(screen.getByRole("button", { name: "Remove draft" }));
    await waitFor(() =>
      expect(JSON.parse(localStorage.getItem(keyA) ?? "{}").drafts).toEqual([]),
    );
    expect(screen.queryByRole("alert")).toBeNull();
    expect(screen.queryByText("Existing saved draft")).toBeNull();
    expect(notify).not.toHaveBeenCalled();
    writeSpy.mockRestore();
  });

  it("refuses a write that would exceed 100 KiB without replacing prior bytes", async () => {
    const baseDrafts = Array.from({ length: 19 }, (_, index) =>
      draft(
        `opaque-draft-id-${String(index).padStart(2, "0")}`,
        "💛".repeat(1300),
      ),
    );
    const original = envelope(baseDrafts);
    expect(new TextEncoder().encode(original).byteLength).toBeLessThan(
      100 * 1024,
    );
    localStorage.setItem(keyA, original);
    render(<SupportPanel notify={vi.fn()} />);
    await screen.findByLabelText("Feedback draft");
    fireEvent.change(screen.getByLabelText("Feedback draft"), {
      target: { value: "💛".repeat(1300) },
    });
    fireEvent.click(screen.getByRole("button", { name: "Save draft" }));
    expect((await screen.findByRole("alert")).textContent).toContain(
      "100 KiB storage limit",
    );
    expect(
      (screen.getByLabelText("Feedback draft") as HTMLTextAreaElement).value,
    ).toBe("💛".repeat(1300));
    expect(localStorage.getItem(keyA)).toBe(original);
  });

  it("rejects empty and overlong draft text with an honest disabled save action", async () => {
    render(<SupportPanel notify={vi.fn()} />);
    const save = await screen.findByRole("button", { name: "Save draft" });
    expect((save as HTMLButtonElement).disabled).toBe(true);
    const textarea = screen.getByLabelText("Feedback draft");
    fireEvent.change(textarea, { target: { value: "x".repeat(4001) } });
    expect((save as HTMLButtonElement).disabled).toBe(true);
    expect(document.body.textContent).toContain("4000 characters");
    expect(localStorage.getItem(keyA)).toBeNull();
  });

  it("enforces the 20 draft cap while permitting edits", async () => {
    const items = Array.from({ length: 20 }, (_, index) =>
      draft(
        `opaque-draft-id-${String(index).padStart(2, "0")}`,
        `Note ${index}`,
      ),
    );
    localStorage.setItem(keyA, envelope(items));
    render(<SupportPanel notify={vi.fn()} />);
    await screen.findByText(
      "You have 20 drafts. Edit or remove one to save another.",
    );
    expect(
      (screen.getByRole("button", { name: "Save draft" }) as HTMLButtonElement)
        .disabled,
    ).toBe(true);
    fireEvent.click(screen.getAllByRole("button", { name: "Edit draft" })[0]);
    fireEvent.change(screen.getByLabelText("Feedback draft"), {
      target: { value: "Edited note" },
    });
    expect(
      (screen.getByRole("button", { name: "Save draft" }) as HTMLButtonElement)
        .disabled,
    ).toBe(false);
    fireEvent.click(screen.getByRole("button", { name: "Save draft" }));
    expect(await screen.findByText("Edited note")).toBeTruthy();
    expect(JSON.parse(localStorage.getItem(keyA) ?? "{}").drafts).toHaveLength(
      20,
    );
  });

  it.each([
    ["malformed JSON", "{"],
    ["unsupported version", envelope([], 9)],
    [
      "duplicate identifiers",
      envelope([
        draft("opaque-draft-id-duplicate"),
        draft("opaque-draft-id-duplicate", "Second"),
      ]),
    ],
    [
      "invalid kind",
      envelope([draft("opaque-draft-id-invalid-kind", "Note", "Purchase")]),
    ],
    [
      "invalid timestamp",
      envelope([
        draft("opaque-draft-id-invalid-time", "Note", "Bug", "yesterday"),
      ]),
    ],
    ["oversized data", "x".repeat(100 * 1024 + 1)],
  ])("surfaces %s without rewriting it on mount", async (_label, raw) => {
    localStorage.setItem(keyA, String(raw));
    const before = localStorage.getItem(keyA);
    const setSpy = vi.spyOn(Storage.prototype, "setItem");
    render(<SupportPanel notify={vi.fn()} />);
    expect(await screen.findByRole("alert")).toBeTruthy();
    expect(localStorage.getItem(keyA)).toBe(before);
    expect(setSpy).not.toHaveBeenCalled();
  });

  it("resets only the current account and workspace key after explicit confirmation", async () => {
    localStorage.setItem(keyA, "invalid data");
    localStorage.setItem(legacyKey, "legacy-bytes-stay-here");
    vi.stubGlobal(
      "confirm",
      vi.fn(() => true),
    );
    const removeSpy = vi.spyOn(Storage.prototype, "removeItem");
    render(<SupportPanel notify={vi.fn()} />);
    await screen.findByRole("alert");
    fireEvent.click(
      screen.getByRole("button", {
        name: "Reset drafts for this account and workspace",
      }),
    );
    await screen.findByLabelText("Feedback draft");
    expect(removeSpy).toHaveBeenCalledTimes(1);
    expect(removeSpy).toHaveBeenCalledWith(keyA);
    expect(localStorage.getItem(keyA)).toBeNull();
    expect(localStorage.getItem(legacyKey)).toBe("legacy-bytes-stay-here");
  });

  it("shows a recoverable load error when localStorage reads are denied", async () => {
    vi.spyOn(Storage.prototype, "getItem").mockImplementation(() => {
      throw new DOMException("Storage denied", "SecurityError");
    });
    const setSpy = vi.spyOn(Storage.prototype, "setItem");
    render(<SupportPanel notify={vi.fn()} />);
    expect(await screen.findByRole("alert")).toBeTruthy();
    expect(document.body.textContent).toContain(
      "Saved drafts could not be read from this device.",
    );
    expect(setSpy).not.toHaveBeenCalled();
  });

  it("keeps malformed drafts in error state when removing the scoped key fails", async () => {
    localStorage.setItem(keyA, "invalid data");
    const original = localStorage.getItem(keyA);
    vi.stubGlobal(
      "confirm",
      vi.fn(() => true),
    );
    vi.spyOn(Storage.prototype, "removeItem").mockImplementation(() => {
      throw new DOMException("Storage denied", "SecurityError");
    });
    render(<SupportPanel notify={vi.fn()} />);
    await screen.findByRole("alert");
    fireEvent.click(
      screen.getByRole("button", {
        name: "Reset drafts for this account and workspace",
      }),
    );
    await waitFor(() =>
      expect(document.body.textContent).toContain("could not be reset"),
    );
    expect(localStorage.getItem(keyA)).toBe(original);
    expect(screen.queryByLabelText("Feedback draft")).toBeNull();
  });

  it("fences notifications against authoritative scope before React rerenders", async () => {
    const notify = vi.fn();
    render(<SupportPanel notify={notify} />);
    fireEvent.change(await screen.findByLabelText("Feedback draft"), {
      target: { value: "Private draft" },
    });
    fixture.setCurrent(scope("actor-b", "workspace-b", 2));
    fireEvent.click(screen.getByRole("button", { name: "Save draft" }));
    expect(notify).not.toHaveBeenCalled();
    expect(localStorage.getItem(keyA)).toBeNull();
  });

  it("does not reload or erase unsaved text when the parent notifies again in the same scope", async () => {
    const getSpy = vi.spyOn(Storage.prototype, "getItem");
    const view = render(<SupportPanel notify={vi.fn()} />);
    fireEvent.change(await screen.findByLabelText("Feedback draft"), {
      target: { value: "Unsaved while rerendering" },
    });
    view.rerender(<SupportPanel notify={vi.fn()} />);
    expect(
      (screen.getByLabelText("Feedback draft") as HTMLTextAreaElement).value,
    ).toBe("Unsaved while rerendering");
    expect(getSpy).toHaveBeenCalledTimes(1);
    expect(localStorage.getItem(keyA)).toBeNull();
  });

  it("isolates actor and workspace drafts and uses generation only as a view fence", async () => {
    const original = envelope([
      draft("opaque-account-a-draft", "Account A saved text"),
    ]);
    localStorage.setItem(keyA, original);
    const view = render(<SupportPanel notify={vi.fn()} />);
    const editor = await screen.findByLabelText("Feedback draft");
    expect(await screen.findByText("Account A saved text")).toBeTruthy();
    fireEvent.change(editor, { target: { value: "Account A unsaved text" } });

    fixture.state = scope("actor-b", "workspace-b", 1);
    fixture.setCurrent(fixture.state);
    view.rerender(<SupportPanel notify={vi.fn()} />);
    const otherEditor = await screen.findByLabelText("Feedback draft");
    expect(screen.queryByText(/Account A/)).toBeNull();
    expect((otherEditor as HTMLTextAreaElement).value).toBe("");

    fireEvent.change(otherEditor, {
      target: { value: "Account B unsaved text" },
    });
    fixture.state = scope("actor-b", "workspace-b", 2);
    fixture.setCurrent(fixture.state);
    view.rerender(<SupportPanel notify={vi.fn()} />);
    const nextGenerationEditor = await screen.findByLabelText("Feedback draft");
    expect((nextGenerationEditor as HTMLTextAreaElement).value).toBe("");
    expect(
      localStorage.getItem("slowlane:feedback-drafts:v1:actor-b:workspace-b"),
    ).toBeNull();

    fixture.state = scope("actor-a", "workspace-a", 2);
    fixture.setCurrent(fixture.state);
    view.rerender(<SupportPanel notify={vi.fn()} />);
    expect(await screen.findByText("Account A saved text")).toBeTruthy();
    expect(screen.queryByText(/Account A unsaved/)).toBeNull();
    expect(localStorage.getItem(keyA)).toBe(original);
  });
});
it("does not overwrite another tab's newly saved draft", async () => {
  const original = draft("original-00000001", "Original draft");
  localStorage.setItem(keyA, envelope([original]));
  render(<SupportPanel notify={vi.fn()} />);
  const editor = await screen.findByLabelText("Feedback draft");
  fireEvent.change(editor, { target: { value: "New local draft" } });
  const other = draft("other-tab-00000001", "Other tab private note");
  localStorage.setItem(keyA, envelope([original, other]));
  window.dispatchEvent(
    new StorageEvent("storage", {
      key: keyA,
      newValue: envelope([original, other]),
    }),
  );
  fireEvent.click(screen.getByRole("button", { name: "Save draft" }));
  const saved = JSON.parse(localStorage.getItem(keyA) ?? "{}");
  expect(
    saved.drafts.some((item: { id: string }) => item.id === other.id),
  ).toBe(true);
});
it("offers nondestructive retry after a temporary initial read failure", async () => {
  localStorage.setItem(
    keyA,
    envelope([draft("original-00000001", "Recoverable draft")]),
  );
  vi.spyOn(Storage.prototype, "getItem").mockImplementationOnce(() => {
    throw new DOMException("temporarily unavailable", "SecurityError");
  });
  render(<SupportPanel notify={vi.fn()} />);
  await screen.findByRole("alert");
  expect(
    screen.getByRole("button", { name: "Retry loading saved drafts" }),
  ).toBeTruthy();
});

it("refuses stale removal and preserves newer saved bytes", async () => {
  const first = draft("original-00000001", "Original draft");
  localStorage.setItem(keyA, envelope([first]));
  render(<SupportPanel notify={vi.fn()} />);
  await screen.findByText("Original draft");
  const newer = envelope([first, draft("other-tab-00000001", "Newer draft")]);
  localStorage.setItem(keyA, newer);
  fireEvent.click(screen.getByRole("button", { name: "Remove draft" }));
  expect(localStorage.getItem(keyA)).toBe(newer);
  expect(
    screen.getByRole("button", { name: "Reload saved drafts" }),
  ).toBeTruthy();
});
it("does not reset replacement bytes changed while confirmation is open", async () => {
  localStorage.setItem(keyA, "invalid old envelope");
  const replacement = envelope([draft("replacement-00001", "New valid draft")]);
  vi.stubGlobal(
    "confirm",
    vi.fn(() => {
      localStorage.setItem(keyA, replacement);
      return true;
    }),
  );
  const remove = vi.spyOn(Storage.prototype, "removeItem");
  render(<SupportPanel notify={vi.fn()} />);
  await screen.findByRole("alert");
  fireEvent.click(
    screen.getByRole("button", {
      name: "Reset drafts for this account and workspace",
    }),
  );
  expect(remove).not.toHaveBeenCalled();
  expect(localStorage.getItem(keyA)).toBe(replacement);
  fireEvent.click(screen.getByRole("button", { name: "Reload saved drafts" }));
  await screen.findByText("New valid draft");
});
it("keeps edits but requires an explicit choice when the edited draft changed on reload", async () => {
  localStorage.setItem(
    keyA,
    envelope([draft("original-00000001", "Original draft")]),
  );
  render(<SupportPanel notify={vi.fn()} />);
  await screen.findByText("Original draft");
  fireEvent.click(screen.getByRole("button", { name: "Edit draft" }));
  fireEvent.change(screen.getByLabelText("Feedback draft"), {
    target: { value: "My unsaved edit" },
  });
  const newer = envelope([draft("original-00000001", "Other tab edit")]);
  localStorage.setItem(keyA, newer);
  fireEvent.click(screen.getByRole("button", { name: "Save draft" }));
  fireEvent.click(screen.getByRole("button", { name: "Reload saved drafts" }));
  await screen.findByText("Other tab edit");
  expect(
    (screen.getByLabelText("Feedback draft") as HTMLTextAreaElement).value,
  ).toBe("My unsaved edit");
  expect(
    (screen.getByRole("button", { name: "Save draft" }) as HTMLButtonElement)
      .disabled,
  ).toBe(true);
  fireEvent.click(
    screen.getByRole("button", {
      name: "Apply my edits to the current saved draft",
    }),
  );
  fireEvent.click(screen.getByRole("button", { name: "Save draft" }));
  const saved = JSON.parse(localStorage.getItem(keyA) ?? "{}");
  expect(saved.drafts).toHaveLength(1);
  expect(saved.drafts[0].text).toBe("My unsaved edit");
});

it("reloads newer drafts while preserving a new draft's kind and text for deliberate save", async () => {
  const first = draft("original-00000001", "Original draft");
  localStorage.setItem(keyA, envelope([first]));
  const notify = vi.fn();
  render(<SupportPanel notify={notify} />);
  await screen.findByText("Original draft");
  fireEvent.click(screen.getByRole("button", { name: "Question" }));
  fireEvent.change(screen.getByLabelText("Feedback draft"), {
    target: { value: "My pending question" },
  });
  const newer = envelope([
    first,
    draft("other-tab-00000001", "Other tab note"),
  ]);
  localStorage.setItem(keyA, newer);
  fireEvent.click(screen.getByRole("button", { name: "Save draft" }));
  expect(localStorage.getItem(keyA)).toBe(newer);
  expect(notify).not.toHaveBeenCalled();
  fireEvent.click(screen.getByRole("button", { name: "Reload saved drafts" }));
  await screen.findByText("Other tab note");
  expect(
    (screen.getByLabelText("Feedback draft") as HTMLTextAreaElement).value,
  ).toBe("My pending question");
  fireEvent.click(screen.getByRole("button", { name: "Save draft" }));
  const saved = JSON.parse(localStorage.getItem(keyA) ?? "{}");
  expect(saved.drafts).toHaveLength(3);
  expect(saved.drafts[2]).toMatchObject({
    kind: "Question",
    text: "My pending question",
  });
});
it("keeps removed draft edits and only makes a separate copy after explicit choice", async () => {
  localStorage.setItem(
    keyA,
    envelope([draft("original-00000001", "Original draft")]),
  );
  render(<SupportPanel notify={vi.fn()} />);
  await screen.findByText("Original draft");
  fireEvent.click(screen.getByRole("button", { name: "Edit draft" }));
  fireEvent.change(screen.getByLabelText("Feedback draft"), {
    target: { value: "Unsaved revision" },
  });
  localStorage.setItem(keyA, envelope([]));
  fireEvent.click(screen.getByRole("button", { name: "Save draft" }));
  fireEvent.click(screen.getByRole("button", { name: "Reload saved drafts" }));
  expect(
    screen.queryByRole("button", {
      name: "Apply my edits to the current saved draft",
    }),
  ).toBeNull();
  expect(
    (screen.getByRole("button", { name: "Save draft" }) as HTMLButtonElement)
      .disabled,
  ).toBe(true);
  fireEvent.click(
    screen.getByRole("button", { name: "Keep my edits as a new draft" }),
  );
  expect(JSON.parse(localStorage.getItem(keyA) ?? "{}").drafts).toEqual([]);
  fireEvent.click(screen.getByRole("button", { name: "Save draft" }));
  const saved = JSON.parse(localStorage.getItem(keyA) ?? "{}");
  expect(saved.drafts).toHaveLength(1);
  expect(saved.drafts[0].id).not.toBe("original-00000001");
  expect(saved.drafts[0].text).toBe("Unsaved revision");
});
it("keeps unsaved text and blocks writes when checking current storage fails", async () => {
  render(<SupportPanel notify={vi.fn()} />);
  await screen.findByLabelText("Feedback draft");
  fireEvent.change(screen.getByLabelText("Feedback draft"), {
    target: { value: "Kept text" },
  });
  const read = vi
    .spyOn(Storage.prototype, "getItem")
    .mockImplementationOnce(() => {
      throw Error("private storage implementation");
    });
  const set = vi.spyOn(Storage.prototype, "setItem");
  fireEvent.click(screen.getByRole("button", { name: "Save draft" }));
  expect(set).not.toHaveBeenCalled();
  expect(screen.queryByText(/private storage/)).toBeNull();
  expect(
    (screen.getByLabelText("Feedback draft") as HTMLTextAreaElement).value,
  ).toBe("Kept text");
  read.mockRestore();
  fireEvent.click(screen.getByRole("button", { name: "Reload saved drafts" }));
  fireEvent.click(screen.getByRole("button", { name: "Save draft" }));
  await screen.findByText("Kept text");
  expect(set).toHaveBeenCalledTimes(1);
});
it("preserves edits on a failed reload and retries without mutation", async () => {
  render(<SupportPanel notify={vi.fn()} />);
  await screen.findByLabelText("Feedback draft");
  fireEvent.change(screen.getByLabelText("Feedback draft"), {
    target: { value: "Kept after failed reload" },
  });
  localStorage.setItem(
    keyA,
    envelope([draft("other-tab-00000001", "Other tab note")]),
  );
  fireEvent.click(screen.getByRole("button", { name: "Save draft" }));
  vi.spyOn(Storage.prototype, "getItem").mockImplementationOnce(() => {
    throw new DOMException("read blocked", "SecurityError");
  });
  const set = vi.spyOn(Storage.prototype, "setItem");
  fireEvent.click(screen.getByRole("button", { name: "Reload saved drafts" }));
  expect(
    (screen.getByLabelText("Feedback draft") as HTMLTextAreaElement).value,
  ).toBe("Kept after failed reload");
  expect(
    (screen.getByRole("button", { name: "Save draft" }) as HTMLButtonElement)
      .disabled,
  ).toBe(true);
  fireEvent.click(screen.getByRole("button", { name: "Reload saved drafts" }));
  await screen.findByText("Other tab note");
  expect(set).not.toHaveBeenCalled();
});
it.each(["actor", "workspace", "generation", "signed_out"])(
  "fences recovery before rerender after %s changes",
  async (change) => {
    localStorage.setItem(keyA, "invalid envelope");
    render(<SupportPanel notify={vi.fn()} />);
    await screen.findByRole("alert");
    const read = vi.spyOn(Storage.prototype, "getItem");
    const remove = vi.spyOn(Storage.prototype, "removeItem");
    const next =
      change === "actor"
        ? scope("actor-b")
        : change === "workspace"
          ? scope("actor-a", "workspace-b")
          : change === "generation"
            ? scope("actor-a", "workspace-a", 2)
            : scope("actor-a", "workspace-a", 1, "signed_out");
    fixture.setCurrent(next);
    fireEvent.click(
      screen.getByRole("button", { name: "Reload saved drafts" }),
    );
    fireEvent.click(
      screen.getByRole("button", {
        name: "Reset drafts for this account and workspace",
      }),
    );
    expect(read).not.toHaveBeenCalled();
    expect(remove).not.toHaveBeenCalled();
  },
);

it("restores actual saved drafts on read-only initial retry without removing or writing bytes", async () => {
  const saved = envelope([draft("original-00000001", "Recoverable draft")]);
  localStorage.setItem(keyA, saved);
  vi.spyOn(Storage.prototype, "getItem").mockImplementationOnce(() => {
    throw Error("private blocked storage detail");
  });
  const remove = vi.spyOn(Storage.prototype, "removeItem"),
    write = vi.spyOn(Storage.prototype, "setItem");
  render(<SupportPanel notify={vi.fn()} />);
  await screen.findByRole("alert");
  expect(screen.queryByText(/private blocked/)).toBeNull();
  fireEvent.click(
    screen.getByRole("button", { name: "Retry loading saved drafts" }),
  );
  await screen.findByText("Recoverable draft");
  expect(localStorage.getItem(keyA)).toBe(saved);
  expect(remove).not.toHaveBeenCalled();
  expect(write).not.toHaveBeenCalled();
});
it("refuses reset when a previously unreadable envelope has not been reviewed", async () => {
  const saved = envelope([draft("original-00000001", "Recoverable draft")]);
  localStorage.setItem(keyA, saved);
  vi.spyOn(Storage.prototype, "getItem").mockImplementationOnce(() => {
    throw Error("unavailable");
  });
  const confirm = vi.fn(() => true);
  vi.stubGlobal("confirm", confirm);
  const remove = vi.spyOn(Storage.prototype, "removeItem");
  render(<SupportPanel notify={vi.fn()} />);
  await screen.findByRole("alert");
  fireEvent.click(
    screen.getByRole("button", {
      name: "Reset drafts for this account and workspace",
    }),
  );
  expect(remove).not.toHaveBeenCalled();
  expect(confirm).not.toHaveBeenCalled();
  expect(localStorage.getItem(keyA)).toBe(saved);
  fireEvent.click(
    screen.getByRole("button", { name: "Retry loading saved drafts" }),
  );
  await screen.findByText("Recoverable draft");
});
it("refuses reset before confirmation when malformed bytes have been replaced", async () => {
  localStorage.setItem(keyA, "bad initial bytes");
  const confirm = vi.fn(() => true);
  vi.stubGlobal("confirm", confirm);
  const remove = vi.spyOn(Storage.prototype, "removeItem");
  render(<SupportPanel notify={vi.fn()} />);
  await screen.findByRole("alert");
  const replacement = envelope([draft("replacement-00001", "New saved draft")]);
  localStorage.setItem(keyA, replacement);
  fireEvent.click(
    screen.getByRole("button", {
      name: "Reset drafts for this account and workspace",
    }),
  );
  expect(confirm).not.toHaveBeenCalled();
  expect(remove).not.toHaveBeenCalled();
  expect(localStorage.getItem(keyA)).toBe(replacement);
});
it("requires another review if saved bytes change again after conflict recovery", async () => {
  localStorage.setItem(
    keyA,
    envelope([draft("original-00000001", "Original draft")]),
  );
  render(<SupportPanel notify={vi.fn()} />);
  await screen.findByText("Original draft");
  fireEvent.click(screen.getByRole("button", { name: "Edit draft" }));
  fireEvent.change(screen.getByLabelText("Feedback draft"), {
    target: { value: "My edits" },
  });
  localStorage.setItem(
    keyA,
    envelope([draft("original-00000001", "First remote change")]),
  );
  fireEvent.click(screen.getByRole("button", { name: "Save draft" }));
  fireEvent.click(screen.getByRole("button", { name: "Reload saved drafts" }));
  const latest = envelope([draft("original-00000001", "Second remote change")]);
  localStorage.setItem(keyA, latest);
  fireEvent.click(
    screen.getByRole("button", {
      name: "Apply my edits to the current saved draft",
    }),
  );
  expect(localStorage.getItem(keyA)).toBe(latest);
  expect(
    (screen.getByRole("button", { name: "Save draft" }) as HTMLButtonElement)
      .disabled,
  ).toBe(true);
  fireEvent.click(screen.getByRole("button", { name: "Reload saved drafts" }));
  await screen.findByText("Second remote change");
  expect(
    (screen.getByLabelText("Feedback draft") as HTMLTextAreaElement).value,
  ).toBe("My edits");
});
it("ignores unrelated storage events and does not reload or erase active input", async () => {
  render(<SupportPanel notify={vi.fn()} />);
  await screen.findByLabelText("Feedback draft");
  fireEvent.change(screen.getByLabelText("Feedback draft"), {
    target: { value: "Active input" },
  });
  window.dispatchEvent(
    new StorageEvent("storage", {
      key: "some-other-key",
      newValue: "new value",
    }),
  );
  expect(
    screen.queryByRole("button", { name: "Reload saved drafts" }),
  ).toBeNull();
  expect(
    (screen.getByLabelText("Feedback draft") as HTMLTextAreaElement).value,
  ).toBe("Active input");
});

it.each([true, false])(
  "preserves the unsaved draft through an explicit saved-data reset (editing %s)",
  async (editing) => {
    const id = "original-00000001";
    localStorage.setItem(keyA, envelope([draft(id, "Original note")]));
    vi.stubGlobal(
      "confirm",
      vi.fn(() => true),
    );
    render(<SupportPanel notify={vi.fn()} />);
    await screen.findByText("Original note");
    if (editing)
      fireEvent.click(screen.getByRole("button", { name: "Edit draft" }));
    fireEvent.click(screen.getByRole("button", { name: "Idea" }));
    fireEvent.change(screen.getByLabelText("Feedback draft"), {
      target: { value: "Unsubmitted idea" },
    });
    localStorage.setItem(keyA, "Bad saved data");
    fireEvent.click(screen.getByRole("button", { name: "Save draft" }));
    fireEvent.click(
      screen.getByRole("button", { name: "Reload saved drafts" }),
    );
    fireEvent.click(
      screen.getByRole("button", {
        name: "Reset drafts for this account and workspace",
      }),
    );
    expect(localStorage.getItem(keyA)).toBeNull();
    expect(
      (screen.getByLabelText("Feedback draft") as HTMLTextAreaElement).value,
    ).toBe("Unsubmitted idea");
    expect(screen.queryByRole("button", { name: "Cancel edit" })).toBeNull();
    fireEvent.click(screen.getByRole("button", { name: "Save draft" }));
    const saved = JSON.parse(localStorage.getItem(keyA) ?? "{}");
    expect(saved.drafts).toHaveLength(1);
    expect(saved.drafts[0]).toMatchObject({
      kind: "Idea",
      text: "Unsubmitted idea",
    });
    expect(saved.drafts[0].id).not.toBe(id);
  },
);
it("checks for a newer record before replacing text with a saved draft", async () => {
  localStorage.setItem(
    keyA,
    envelope([draft("original-00000001", "Original note")]),
  );
  render(<SupportPanel notify={vi.fn()} />);
  await screen.findByText("Original note");
  fireEvent.change(screen.getByLabelText("Feedback draft"), {
    target: { value: "Unsubmitted question" },
  });
  const newer = envelope([draft("original-00000001", "Newer saved draft")]);
  localStorage.setItem(keyA, newer);
  fireEvent.click(screen.getByRole("button", { name: "Edit draft" }));
  expect(
    (screen.getByLabelText("Feedback draft") as HTMLTextAreaElement).value,
  ).toBe("Unsubmitted question");
  expect(localStorage.getItem(keyA)).toBe(newer);
  expect(
    screen.getByRole("button", { name: "Reload saved drafts" }),
  ).toBeTruthy();
});
