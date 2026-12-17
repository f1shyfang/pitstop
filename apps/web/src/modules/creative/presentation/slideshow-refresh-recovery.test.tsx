// @vitest-environment jsdom

import { createHash } from "node:crypto";
import {
  act,
  cleanup,
  fireEvent,
  render,
  screen,
  waitFor,
} from "@testing-library/react";
import type { ComponentProps } from "react";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import {
  useWorkspace,
  WorkspaceProvider,
} from "@/components/providers/workspace-provider";
import { hashCreativeInput } from "../application/creative-service";
import { useWorkspaceApi } from "../client/workspace-client";
import type { CreateVariant } from "../domain/contracts";
import {
  canonicalCreationJson,
  variantCreationIntent,
} from "../domain/variant-creation";
import { SavedVariantInputs } from "./saved-variant-inputs";
import { StudioBuilder } from "./studio-builder";

const auth = vi.hoisted(() => ({
  isLoaded: true,
  isSignedIn: true,
  sessionId: "slide-refresh-a",
  userId: "slide-user-a",
}));
vi.mock("@clerk/nextjs", () => ({
  useAuth: () => auth,
  useClerk: () => ({ signOut: vi.fn() }),
}));
vi.mock("next/navigation", () => ({
  useSearchParams: () => new URLSearchParams(),
}));
vi.mock("next/image", () => ({
  default: ({
    unoptimized: _,
    ...props
  }: ComponentProps<"img"> & { unoptimized?: boolean }) => (
    // biome-ignore lint/performance/noImgElement: controlled preview.
    <img {...props} alt={props.alt ?? ""} />
  ),
}));
vi.mock("next/link", () => ({
  default: (props: ComponentProps<"a">) => <a {...props} />,
}));
vi.mock("@/components/fastlane/app", () => ({
  UploadArea: () => <span>Controlled upload</span>,
}));
const id = (n: number) =>
  `af000000-0000-4000-8000-${String(n).padStart(12, "0")}`;
const media = { assetId: id(3), version: 2 };
const creative = {
  id: id(4),
  title: "Private slides",
  formatKey: "slideshow",
  modeKey: "slideshow",
  version: 1,
};
// GET /variants projects the stored input under "input".
function listed<T extends { draftInput: unknown }>(row: T) {
  const { draftInput, ...rest } = row;
  return { ...rest, input: draftInput };
}
const originalVariant = () => ({
  id: id(5),
  creativeId: creative.id,
  lifecycle: "draft",
  draftInput: {
    formatKey: "slideshow",
    modeKey: "slideshow",
    prompt: "Original",
    media: [media],
    sets: [],
    slideComposition: {
      version: 1 as const,
      slides: [{ media, text: "Original card" }],
    },
  },
  script: null,
});
const original = () => ({
  actor: {
    id: id(2),
    displayName: "Same name",
    imageUrl: null,
    email: null,
    timezone: "UTC",
    region: null,
  },
  workspaces: [
    {
      id: id(1),
      name: "Private workspace",
      role: "member",
      joinedAt: "2025-01-01T00:00:00.000Z",
    },
  ],
  selectedWorkspaceId: id(1),
  preferenceVersion: 1,
  nextWorkspaceCursor: null,
});
let bootstrap = original(),
  variant = originalVariant(),
  mode: "builder" | "saved" = "builder";
let calls: Array<{ path: string; init: RequestInit }> = [];
const ok = (data: unknown) =>
  Response.json({ data, meta: { requestId: "controlled" } });
const notify = vi.fn(),
  onSaved = vi.fn();
function response(path: string, init: RequestInit): Response {
  if (path === "/api/identity/bootstrap") return ok(bootstrap);
  if (path.endsWith("/capabilities"))
    return ok({
      capabilities: [
        {
          formatKey: "slideshow",
          modeKey: "slideshow",
          available: false,
          models: [],
          options: [],
          draftInput: {
            slideComposition: {
              version: 1,
              maxSlides: 50,
              maxTextLength: 5000,
            },
          },
        },
      ],
    });
  if (path.endsWith("/preferences"))
    return ok({ workspace: { language: "English", version: 1 } });
  if (path.includes("/media?"))
    return ok({
      media: [
        {
          id: media.assetId,
          version: 2,
          status: "ready",
          mediaType: "image",
          context: "slideshow_member",
          mimeType: "image/png",
          bytes: 3,
        },
      ],
    });
  if (path.includes("/sets?")) return ok({ sets: [] });
  if (path.endsWith(`/creatives/${creative.id}`)) return ok({ creative });
  if (
    path.endsWith(`/creatives/${creative.id}/variants`) &&
    init.method !== "POST"
  )
    return ok({ variants: [listed(variant)] });
  throw Error(`Unexpected controlled request ${path}`);
}
function Saved() {
  const api = useWorkspaceApi();
  return (
    <SavedVariantInputs
      api={api}
      creative={creative}
      variant={variant}
      notify={notify}
      onSaved={onSaved}
    />
  );
}
function Gate() {
  const scope = useWorkspace();
  return scope.status === "ready" && scope.actor && scope.selectedWorkspace ? (
    <div
      key={`${scope.actor.id}:${scope.selectedWorkspace.id}:${scope.generation}`}
    >
      {mode === "builder" ? (
        <StudioBuilder slug="slideshow" notify={notify} onSaved={onSaved} />
      ) : (
        <Saved />
      )}
    </div>
  ) : null;
}
const tree = () => (
  <WorkspaceProvider>
    <Gate />
  </WorkspaceProvider>
);
async function mount(
  handle?: (
    path: string,
    init: RequestInit,
  ) => Response | Promise<Response> | undefined,
) {
  vi.stubGlobal("fetch", async (path: string, init: RequestInit) => {
    calls.push({ path, init });
    return handle?.(path, init) ?? response(path, init);
  });
  const view = render(tree());
  await act(async () => {});
  return view;
}
async function click(name: string | RegExp) {
  await act(async () => fireEvent.click(screen.getByRole("button", { name })));
}
async function refresh(kind = "focus") {
  await act(async () => window.dispatchEvent(new Event(kind)));
  await screen.findByLabelText("Slide 1 text");
}
function change() {
  fireEvent.change(screen.getByLabelText("Slide 1 text"), {
    target: { value: "Unsaved private card\n  exact" },
  });
}
beforeEach(() => {
  bootstrap = original();
  variant = originalVariant();
  mode = "builder";
  calls = [];
  sessionStorage.clear();
  notify.mockClear();
  onSaved.mockClear();
  auth.sessionId = `slide-refresh-${crypto.randomUUID()}`;
  auth.userId = "slide-user-a";
  auth.isLoaded = true;
  auth.isSignedIn = true;
});
afterEach(() => {
  cleanup();
  vi.unstubAllGlobals();
  vi.restoreAllMocks();
});
it("restores an unsent new slide sequence across two unchanged focus/online bootstraps without a write", async () => {
  await mount();
  await screen.findByRole("checkbox", { name: /Select media/ });
  fireEvent.click(screen.getByRole("checkbox"));
  await click("Initialize slide sequence");
  change();
  await refresh();
  await refresh("online");
  expect(screen.getByLabelText("Slide 1 text")).toHaveProperty(
    "value",
    "Unsaved private card\n  exact",
  );
  expect(
    calls.filter(
      ({ path, init }) => path.includes("/creative/") && init.method === "POST",
    ),
  ).toHaveLength(0);
});
it("restores resumed slide edits only after a fresh exact parent read", async () => {
  mode = "saved";
  await mount();
  await click("Resume selected variant inputs");
  await screen.findByLabelText("Slide 1 text");
  change();
  await refresh();
  expect(screen.getByLabelText("Slide 1 text")).toHaveProperty(
    "value",
    "Unsaved private card\n  exact",
  );
  expect(
    calls.some(({ path }) =>
      path.endsWith(`/creatives/${creative.id}/variants`),
    ),
  ).toBe(true);
  expect(
    calls.filter(
      ({ path, init }) => path.includes("/creative/") && init.method === "POST",
    ),
  ).toHaveLength(0);
});
function deferred<T = Response>() {
  let resolve!: (value: T) => void, reject!: (error: unknown) => void;
  const promise = new Promise<T>((r, j) => {
    resolve = r;
    reject = j;
  });
  return { promise, resolve, reject };
}
it.each(["actor", "workspace", "session", "role"])(
  "does not revive private slide text after a real %s departure and return",
  async (kind) => {
    const view = await mount();
    await screen.findByRole("checkbox", { name: /Select media/ });
    fireEvent.click(screen.getByRole("checkbox"));
    await click("Initialize slide sequence");
    change();
    const session = auth.sessionId;
    if (kind === "actor") bootstrap.actor.id = id(20);
    if (kind === "workspace") {
      bootstrap.workspaces[0].id = id(21);
      bootstrap.selectedWorkspaceId = id(21);
    }
    if (kind === "role") bootstrap.workspaces[0].role = "owner";
    if (kind === "session") {
      auth.sessionId = "other-session";
      view.rerender(tree());
    }
    await act(async () => window.dispatchEvent(new Event("focus")));
    await screen.findByRole("button", { name: "Initialize slide sequence" });
    expect(
      screen.queryByDisplayValue("Unsaved private card\n  exact"),
    ).toBeNull();
    bootstrap = original();
    auth.sessionId = session;
    view.rerender(tree());
    await act(async () => window.dispatchEvent(new Event("online")));
    await screen.findByRole("button", { name: "Initialize slide sequence" });
    expect(
      screen.queryByDisplayValue("Unsaved private card\n  exact"),
    ).toBeNull();
  },
);
it("does not treat an input from a different creative as the original parent", async () => {
  mode = "saved";
  await mount();
  await click("Resume selected variant inputs");
  await screen.findByLabelText("Slide 1 text");
  change();
  variant = { ...variant, creativeId: id(77) };
  await act(async () => window.dispatchEvent(new Event("focus")));
  await screen.findByLabelText("Recovered slide 1 text");
  expect(
    screen.queryByRole("button", { name: "Save as new variant" }),
  ).toBeNull();
  expect(posts()).toHaveLength(0);
});
it("keeps recovered edits read only when the saved parent changed and requires explicit discard", async () => {
  mode = "saved";
  await mount();
  await click("Resume selected variant inputs");
  await screen.findByLabelText("Slide 1 text");
  change();
  variant = {
    ...variant,
    draftInput: { ...variant.draftInput, prompt: "Replaced upstream" },
  };
  await act(async () => window.dispatchEvent(new Event("focus")));
  await screen.findByLabelText("Recovered slide 1 text");
  expect(screen.getByLabelText("Recovered slide 1 text")).toHaveProperty(
    "value",
    "Unsaved private card\n  exact",
  );
  expect(
    screen.queryByRole("button", { name: "Save as new variant" }),
  ).toBeNull();
  await click("Discard recovered slide edits");
  expect(
    screen.getByRole("button", { name: "Resume selected variant inputs" }),
  ).toBeTruthy();
});
it("preserves recovered text after failed readback and restores it only on explicit successful read retry", async () => {
  mode = "saved";
  let fail = false;
  await mount((path) =>
    fail && path.endsWith(`/creatives/${creative.id}/variants`)
      ? Promise.reject(Error("offline"))
      : undefined,
  );
  await click("Resume selected variant inputs");
  await screen.findByLabelText("Slide 1 text");
  change();
  fail = true;
  await act(async () => window.dispatchEvent(new Event("focus")));
  await screen.findByLabelText("Recovered slide 1 text");
  expect(
    screen.queryByRole("button", { name: "Save as new variant" }),
  ).toBeNull();
  fail = false;
  await click("Retry recovered slide readback");
  expect(await screen.findByLabelText("Slide 1 text")).toHaveProperty(
    "value",
    "Unsaved private card\n  exact",
  );
});
it("ignores an older held parent proof across a second automatic refresh", async () => {
  mode = "saved";
  let held = false;
  const old = deferred();
  await mount((path) => {
    if (held && path.endsWith(`/creatives/${creative.id}/variants`)) {
      held = false;
      return old.promise;
    }
    return undefined;
  });
  await click("Resume selected variant inputs");
  await screen.findByLabelText("Slide 1 text");
  change();
  held = true;
  await act(async () => window.dispatchEvent(new Event("focus")));
  await screen.findByText(
    "Checking the saved parent before restoring slide edits.",
  );
  variant = {
    ...variant,
    draftInput: { ...variant.draftInput, prompt: "Changed" },
  };
  await act(async () => window.dispatchEvent(new Event("online")));
  await screen.findByLabelText("Recovered slide 1 text");
  await act(async () => old.resolve(ok({ variants: [originalVariant()] })));
  expect(
    screen.queryByRole("button", { name: "Save as new variant" }),
  ).toBeNull();
});

const posts = () =>
  calls.filter(
    ({ path, init }) => path.endsWith("/variants") && init.method === "POST",
  );
function child(command: CreateVariant) {
  const receipt = {
    creationId: command.creationId,
    requestHash: createHash("sha256")
      .update(
        canonicalCreationJson(
          variantCreationIntent(
            { workspaceId: id(1), actorId: id(2) },
            creative.id,
            command,
          ),
        ),
      )
      .digest("hex"),
  };
  return {
    id: command.creationId,
    creativeId: creative.id,
    parentVariantId: variant.id,
    lifecycle: "draft",
    draftInput: command.input,
    script: null,
    creationReceipt: receipt,
  };
}
it.each(["held", "lost"])(
  "retains the exact child identity and requires explicit resolution after a committed %s response across two refreshes",
  async (outcome) => {
    mode = "saved";
    const reply = deferred();
    let savedChild: ReturnType<typeof child> | undefined;
    await mount((path, init) => {
      if (path.endsWith("/variants") && init.method === "POST") {
        const command = JSON.parse(String(init.body));
        savedChild = child(command);
        return outcome === "held"
          ? reply.promise
          : Promise.reject(Error("Lost committed response"));
      }
      if (path.endsWith("/variants") && init.method !== "POST")
        return ok({
          variants: [
            listed(variant),
            ...(savedChild ? [listed(savedChild)] : []),
          ],
        });
    });
    await click("Resume selected variant inputs");
    await screen.findByLabelText("Slide 1 text");
    change();
    await click("Save as new variant");
    await waitFor(() => expect(posts()).toHaveLength(1));
    await refresh();
    expect(screen.getByLabelText("Slide 1 text")).toHaveProperty(
      "value",
      "Unsaved private card\n  exact",
    );
    if (outcome === "held") {
      expect(
        screen.getByRole("button", {
          name: /Saving new variant|Earlier save found; review a separate copy first/,
        }),
      ).toHaveProperty("disabled", true);
      await act(async () =>
        reply.resolve(
          ok({ variant: { ...savedChild, input: savedChild?.draftInput } }),
        ),
      );
    }
    await refresh("online");
    expect(
      screen.getByRole("button", {
        name: "Earlier save found; review a separate copy first",
      }),
    ).toHaveProperty("disabled", true);
    expect(screen.getByText(/was found by exact receipt/)).toBeTruthy();
    expect(posts()).toHaveLength(1);
    expect(notify).not.toHaveBeenCalled();
    const stored = Array.from({ length: sessionStorage.length }, (_, index) =>
      sessionStorage.getItem(sessionStorage.key(index) ?? ""),
    ).join("");
    expect(stored).not.toContain("Unsaved private");
  },
);
it("requires a deliberate exact reconstructed retry after an uncommitted lost child response", async () => {
  mode = "saved";
  let first = true;
  await mount((path, init) => {
    if (path.endsWith("/variants") && init.method === "POST") {
      if (first) {
        first = false;
        return Promise.reject(Error("Lost response"));
      }
      const row = child(JSON.parse(String(init.body)));
      return ok({ variant: { ...row, input: row.draftInput } });
    }
  });
  await click("Resume selected variant inputs");
  await screen.findByLabelText("Slide 1 text");
  change();
  await click("Save as new variant");
  await screen.findByRole("button", { name: "Retry earlier save" });
  await refresh();
  expect(posts()).toHaveLength(1);
  await click("Retry reconstructed save");
  await waitFor(() => expect(posts()).toHaveLength(2));
  expect(posts()[0].init.body).toEqual(posts()[1].init.body);
});
it("keeps a held unkeyed initial save conservatively blocked through repeated unchanged refreshes", async () => {
  const reply = deferred();
  await mount((path, init) => {
    if (path.endsWith("/creatives") && init.method === "POST")
      return ok({ creative });
    if (path.endsWith("/variants") && init.method === "POST")
      return reply.promise;
    if (path.endsWith("/variants")) return ok({ variants: [] });
  });
  await screen.findByRole("checkbox", { name: /Select media/ });
  fireEvent.click(screen.getByRole("checkbox"));
  await click("Initialize slide sequence");
  change();
  await click("Save draft");
  await waitFor(() => expect(posts()).toHaveLength(1));
  await refresh();
  expect(screen.getByRole("button", { name: "Save draft" })).toHaveProperty(
    "disabled",
    true,
  );
  await act(async () => reply.reject(Error("lost reply")));
  await refresh("online");
  expect(screen.getByLabelText("Slide 1 text")).toHaveProperty(
    "value",
    "Unsaved private card\n  exact",
  );
  expect(screen.getByRole("button", { name: "Save draft" })).toHaveProperty(
    "disabled",
    true,
  );
  expect(
    screen.getByText(/An earlier slide save may still complete/),
  ).toBeTruthy();
  expect(posts()).toHaveLength(1);
});

it("shows a conservative notice when the bounded page-memory recovery has expired", async () => {
  await mount();
  await screen.findByRole("checkbox", { name: /Select media/ });
  fireEvent.click(screen.getByRole("checkbox"));
  await click("Initialize slide sequence");
  change();
  vi.spyOn(Date, "now").mockReturnValue(Date.now() + 16 * 60 * 1000);
  await act(async () => window.dispatchEvent(new Event("focus")));
  await screen.findByText(
    /earlier local slide draft could not be restored safely/,
  );
  expect(
    screen.queryByDisplayValue("Unsaved private card\n  exact"),
  ).toBeNull();
  expect(posts()).toHaveLength(0);
});
it.each([false, true])(
  "does not replace a newer recovery marker when its child is present=%s",
  async (represented) => {
    mode = "saved";
    let replacementChild: ReturnType<typeof child> | undefined;
    await mount((path, init) => {
      if (path.endsWith("/variants") && init.method === "POST")
        return Promise.reject(Error("lost"));
      if (path.endsWith("/variants") && replacementChild)
        return ok({ variants: [listed(variant), listed(replacementChild)] });
      return undefined;
    });
    await click("Resume selected variant inputs");
    await screen.findByLabelText("Slide 1 text");
    change();
    await click("Save as new variant");
    await screen.findByRole("button", { name: "Retry earlier save" });
    const key = sessionStorage.key(0);
    if (!key) throw Error("Expected receipt marker");
    const replacement = JSON.stringify({
      creativeId: creative.id,
      parentId: variant.id,
      creationId: id(99),
      requestHash: "f".repeat(64),
    });
    sessionStorage.setItem(key, replacement);
    if (represented)
      replacementChild = {
        id: id(99),
        creativeId: creative.id,
        parentVariantId: variant.id,
        lifecycle: "draft",
        draftInput: variant.draftInput,
        script: null,
        creationReceipt: { creationId: id(99), requestHash: "f".repeat(64) },
      };
    await act(async () => window.dispatchEvent(new Event("focus")));
    await screen.findByLabelText("Recovered slide 1 text");
    expect(sessionStorage.getItem(key)).toBe(replacement);
    expect(
      screen.queryByRole("button", { name: "Retry reconstructed save" }),
    ).toBeNull();
    expect(posts()).toHaveLength(1);
  },
);

it("preserves further local Builder edits while parent verification fails and offers a read-only retry", async () => {
  let fail = false;
  let row: Record<string, unknown> | undefined;
  await mount((path, init) => {
    if (path.endsWith("/creatives") && init.method === "POST")
      return ok({ creative });
    if (path.endsWith("/variants") && init.method === "POST") {
      const command = JSON.parse(String(init.body));
      const writingLanguage = {
        source: "workspace",
        language: "en",
        version: 1,
      };
      row = {
        id: id(50),
        creativeId: creative.id,
        lifecycle: "draft",
        input: command.input,
        draftInput: command.input,
        writingLanguage,
        script: null,
        inputHash: hashCreativeInput({
          creativeId: creative.id,
          parentVariantId: null,
          draftInput: command.input,
          script: command.script ?? null,
          language: "en",
          writingLanguage,
        }),
      };
      return ok({ variant: row });
    }
    if (path.endsWith("/variants"))
      return fail
        ? Promise.reject(Error("read offline"))
        : ok({ variants: row ? [row] : [] });
  });
  await screen.findByRole("checkbox", { name: /Select media/ });
  fireEvent.click(screen.getByRole("checkbox"));
  await click("Initialize slide sequence");
  change();
  await click("Save draft");
  await screen.findByRole("button", { name: "Save a new draft revision" });
  fail = true;
  await refresh();
  await screen.findByRole("button", {
    name: "Retry recovered slide parent readback",
  });
  fireEvent.change(screen.getByLabelText("Slide 1 text"), {
    target: { value: "Further unsaved edits" },
  });
  await refresh("online");
  expect(screen.getByLabelText("Slide 1 text")).toHaveProperty(
    "value",
    "Further unsaved edits",
  );
  fail = false;
  await click("Retry recovered slide parent readback");
  await waitFor(() =>
    expect(screen.getByRole("button", { name: "Save draft" })).toHaveProperty(
      "disabled",
      false,
    ),
  );
  expect(posts()).toHaveLength(1);
});

it("hides recovered private text if fresh scoped parent readback denies access", async () => {
  mode = "saved";
  let deny = false;
  await mount((path) =>
    deny && path.endsWith("/variants")
      ? Response.json(
          {
            error: {
              code: "FORBIDDEN",
              message: "Forbidden.",
              requestId: "controlled",
            },
          },
          { status: 403 },
        )
      : undefined,
  );
  await click("Resume selected variant inputs");
  await screen.findByLabelText("Slide 1 text");
  change();
  deny = true;
  await act(async () => window.dispatchEvent(new Event("focus")));
  await screen.findByText(
    /Access to the saved slide draft is unavailable|earlier local slide edits could not be restored safely/,
  );
  expect(
    screen.queryByDisplayValue("Unsaved private card\n  exact"),
  ).toBeNull();
  expect(posts()).toHaveLength(0);
});

async function initializedBuilder() {
  await screen.findByRole("checkbox", { name: /Select media/ });
  fireEvent.click(screen.getByRole("checkbox"));
  await click("Initialize slide sequence");
  change();
  await waitFor(() =>
    expect(screen.getByRole("button", { name: "Save draft" })).toHaveProperty(
      "disabled",
      false,
    ),
  );
}
function expireSlideClock() {
  vi.spyOn(Date, "now").mockReturnValue(Date.now() + 16 * 60 * 1000);
}
const initialSaver = () =>
  screen.getByRole("button", { name: "Save draft" }) as HTMLButtonElement;
function promptField() {
  return screen.getByLabelText("Script or prompt") as HTMLTextAreaElement;
}
it.each(["fresh", "expired before save", "expired mid-transport"])(
  "keeps one unkeyed initial variant transport across refresh: %s",
  async (phase) => {
    const reply = deferred();
    await mount((path, init) => {
      if (path.endsWith("/creatives") && init.method === "POST")
        return ok({ creative });
      if (path.endsWith("/variants") && init.method === "POST")
        return reply.promise;
      if (path.endsWith("/variants")) return ok({ variants: [] });
    });
    await initializedBuilder();
    if (phase === "expired before save") expireSlideClock();
    await click("Save draft");
    await waitFor(() => expect(posts()).toHaveLength(1));
    if (phase === "expired mid-transport") {
      expireSlideClock();
      fireEvent.change(promptField(), {
        target: { value: "Attempted edit during transport" },
      });
    }
    await refresh();
    expect(initialSaver().disabled).toBe(true);
    await click("Save draft");
    expect(posts()).toHaveLength(1);
    expect(screen.getByLabelText("Slide 1 text")).toHaveProperty(
      "value",
      "Unsaved private card\n  exact",
    );
    await act(async () => reply.reject(Error("lost")));
    expect(initialSaver().disabled).toBe(true);
  },
);
it("locks draft controls during parent creation and preserves the reviewed text through the single variant send", async () => {
  const parent = deferred(),
    variantReply = deferred();
  await mount((path, init) => {
    if (path.endsWith("/creatives") && init.method === "POST")
      return parent.promise;
    if (path.endsWith("/variants") && init.method === "POST")
      return variantReply.promise;
    if (path.endsWith("/variants")) return ok({ variants: [] });
  });
  await initializedBuilder();
  const before = promptField().value;
  await click("Save draft");
  const controls = promptField().closest("fieldset");
  expect(controls?.disabled || promptField().disabled).toBe(true);
  fireEvent.change(promptField(), {
    target: { value: "Unreviewed pending change" },
  });
  expect(promptField().value).toBe(before);
  await act(async () => parent.resolve(ok({ creative })));
  await waitFor(() => expect(posts()).toHaveLength(1));
  expect(JSON.parse(String(posts()[0].init.body)).input.prompt).toBe(before);
  await act(async () => variantReply.reject(Error("lost")));
  await refresh();
  expect(initialSaver().disabled).toBe(true);
  expect(promptField().value).toBe(before);
});
it.each([false, true])(
  "does not drop unresolved variant ownership after malformed ACK and edit/revert=%s",
  async (edit) => {
    const reply = deferred();
    await mount((path, init) => {
      if (path.endsWith("/creatives") && init.method === "POST")
        return ok({ creative });
      if (path.endsWith("/variants") && init.method === "POST")
        return reply.promise;
      if (path.endsWith("/variants")) return ok({ variants: [] });
    });
    await initializedBuilder();
    const before = promptField().value;
    await click("Save draft");
    await waitFor(() => expect(posts()).toHaveLength(1));
    if (edit) {
      fireEvent.change(promptField(), { target: { value: "Change" } });
      fireEvent.change(promptField(), { target: { value: before } });
    }
    await act(async () => reply.resolve(ok({ variant: {} })));
    expect(initialSaver().disabled).toBe(true);
    await click("Save draft");
    expect(posts()).toHaveLength(1);
    expect(notify).not.toHaveBeenCalled();
    expect(onSaved).not.toHaveBeenCalled();
  },
);

it("keeps the unresolved initial write fence after its settled payload expires", async () => {
  await mount((path, init) => {
    if (path.endsWith("/creatives") && init.method === "POST")
      return ok({ creative });
    if (path.endsWith("/variants") && init.method === "POST")
      return Promise.reject(Error("lost"));
    if (path.endsWith("/variants")) return ok({ variants: [] });
  });
  await initializedBuilder();
  await click("Save draft");
  await screen.findByText(/slide save outcome is uncertain/);
  expireSlideClock();
  await act(async () => window.dispatchEvent(new Event("focus")));
  await screen.findByText(/An earlier slide save may still complete/);
  expect(initialSaver().disabled).toBe(true);
  expect(
    screen.queryByDisplayValue("Unsaved private card\n  exact"),
  ).toBeNull();
  await click("Save draft");
  expect(posts()).toHaveLength(1);
});
it("does not invent variant uncertainty when only a known parent's title request lost its reply", async () => {
  let row: Record<string, unknown> | undefined;
  const parentRecord = { ...creative, title: "Slideshow draft" };
  await mount((path, init) => {
    if (path.endsWith("/creatives") && init.method === "POST")
      return ok({ creative: parentRecord });
    if (path.endsWith(`/creatives/${creative.id}`) && init.method === "PATCH")
      return Promise.reject(Error("Lost title response"));
    if (path.endsWith(`/creatives/${creative.id}`))
      return ok({ creative: parentRecord });
    if (path.endsWith("/variants") && init.method === "POST") {
      const command = JSON.parse(String(init.body));
      const writingLanguage = {
        source: "workspace",
        language: "en",
        version: 1,
      };
      row = {
        id: id(60),
        creativeId: creative.id,
        lifecycle: "draft",
        input: command.input,
        draftInput: command.input,
        script: null,
        writingLanguage,
        inputHash: hashCreativeInput({
          creativeId: creative.id,
          parentVariantId: null,
          draftInput: command.input,
          script: command.script ?? null,
          language: "en",
          writingLanguage,
        }),
      };
      return ok({ variant: row });
    }
    if (path.endsWith("/variants")) return ok({ variants: row ? [row] : [] });
  });
  await initializedBuilder();
  await click("Save draft");
  await screen.findByRole("button", { name: "Save a new draft revision" });
  fireEvent.change(screen.getByLabelText("Draft title"), {
    target: { value: "Edited title" },
  });
  await click("Save a new draft revision");
  await screen.findByText("Lost title response");
  expect(posts()).toHaveLength(1);
  expect(
    screen.getByRole("button", { name: "Save a new draft revision" }),
  ).toHaveProperty("disabled", false);
  await refresh();
  expect(screen.getByLabelText("Draft title")).toHaveProperty(
    "value",
    "Edited title",
  );
  expect(
    screen.getByRole("button", { name: "Save a new draft revision" }),
  ).toHaveProperty("disabled", false);
  expect(
    screen.queryByText(/An earlier slide save may still complete/),
  ).toBeNull();
});

async function beginSlideEdit() {
  await click("Resume selected variant inputs");
  await screen.findByLabelText("Slide 1 text");
  change();
  await waitFor(() =>
    expect(
      screen.getByRole("button", { name: "Save as new variant" }),
    ).toHaveProperty("disabled", false),
  );
}
it.each([true, false])(
  "keeps an explicitly reviewed parent copy editable after another refresh, original found=%s",
  async (represented) => {
    mode = "saved";
    let prior: ReturnType<typeof child> | undefined;
    await mount((path, init) => {
      if (path.endsWith("/variants") && init.method === "POST") {
        prior = child(JSON.parse(String(init.body)));
        return Promise.reject(Error("lost"));
      }
      if (path.endsWith("/variants") && prior && represented)
        return ok({ variants: [listed(variant), listed(prior)] });
    });
    await beginSlideEdit();
    await click("Save as new variant");
    await screen.findByRole("button", { name: "Retry earlier save" });
    await refresh();
    fireEvent.click(
      await screen.findByRole("checkbox", {
        name: /I reviewed the saved variants/,
      }),
    );
    await click("Start a new parent copy after review");
    expect(sessionStorage.length).toBe(0);
    fireEvent.change(screen.getByLabelText("Slide 1 text"), {
      target: { value: "A different story" },
    });
    await refresh("online");
    expect(screen.getByLabelText("Slide 1 text")).toHaveProperty(
      "value",
      "A different story",
    );
    expect(
      screen.getByRole("button", { name: "Save as new variant" }),
    ).toHaveProperty("disabled", false);
    expect(posts()).toHaveLength(1);
  },
);
it.each([true, false])(
  "rechecks storage on explicit Retry, outstanding receipt=%s",
  async (outstanding) => {
    mode = "saved";
    await mount((path, init) =>
      path.endsWith("/variants") && init.method === "POST"
        ? Promise.reject(Error("lost"))
        : undefined,
    );
    await beginSlideEdit();
    if (outstanding) {
      await click("Save as new variant");
      await screen.findByRole("button", { name: "Retry earlier save" });
    }
    const getItem = Storage.prototype.getItem;
    const unavailable = vi
      .spyOn(Storage.prototype, "getItem")
      .mockImplementation(function (this: Storage, key: string) {
        if (key.startsWith("creative.saved-child.v1:"))
          throw new DOMException("No storage", "SecurityError");
        return getItem.call(this, key);
      });
    await act(async () => window.dispatchEvent(new Event("focus")));
    await screen.findByLabelText("Recovered slide 1 text");
    unavailable.mockRestore();
    await click("Retry recovered slide readback");
    expect(await screen.findByLabelText("Slide 1 text")).toHaveProperty(
      "value",
      "Unsaved private card\n  exact",
    );
    expect(posts()).toHaveLength(outstanding ? 1 : 0);
  },
);
it.each(["removed", "changed", "malformed", "unchanged"])(
  "rechecks the actual marker before accepting a held parent read, marker %s",
  async (state) => {
    mode = "saved";
    const list = deferred();
    let holding = false;
    await mount((path, init) => {
      if (path.endsWith("/variants") && init.method === "POST")
        return Promise.reject(Error("lost"));
      if (path.endsWith("/variants") && holding) return list.promise;
    });
    await beginSlideEdit();
    await click("Save as new variant");
    await screen.findByRole("button", { name: "Retry earlier save" });
    const key = sessionStorage.key(0);
    if (!key) throw Error("Expected a recovery key");
    const raw = sessionStorage.getItem(key);
    if (!raw) throw Error("Expected a saved marker");
    holding = true;
    await act(async () => window.dispatchEvent(new Event("focus")));
    await screen.findByText(
      "Checking the saved parent before restoring slide edits.",
    );
    if (state === "removed") sessionStorage.removeItem(key);
    if (state === "malformed") sessionStorage.setItem(key, "invalid");
    if (state === "changed")
      sessionStorage.setItem(
        key,
        JSON.stringify({
          ...JSON.parse(raw),
          creationId: id(61),
          requestHash: "2".repeat(64),
        }),
      );
    const expected = sessionStorage.getItem(key);
    await act(async () => list.resolve(ok({ variants: [listed(variant)] })));
    await screen.findByLabelText(
      state === "unchanged" ? "Slide 1 text" : "Recovered slide 1 text",
    );
    expect(sessionStorage.getItem(key)).toBe(expected);
    expect(posts()).toHaveLength(1);
  },
);

it.each(["same", "changed", "removed", "read-failed", "both-failed"])(
  "rechecks original marker on deliberate reconstructed retry after the proof read %s",
  async (kind) => {
    mode = "saved";
    await mount((path, init) =>
      path.endsWith("/variants") && init.method === "POST"
        ? Promise.reject(Error("lost"))
        : undefined,
    );
    await beginSlideEdit();
    await click("Save as new variant");
    await screen.findByRole("button", { name: "Retry earlier save" });
    const key = sessionStorage.key(0);
    if (!key) throw Error("Expected a recovery key");
    const raw = sessionStorage.getItem(key);
    if (!raw) throw Error("Expected a saved marker");
    await refresh();
    await screen.findByRole("button", { name: "Retry reconstructed save" });
    if (kind === "removed") sessionStorage.removeItem(key);
    if (["changed", "read-failed", "both-failed"].includes(kind))
      sessionStorage.setItem(
        key,
        JSON.stringify({
          ...JSON.parse(raw),
          creationId: id(61),
          requestHash: "2".repeat(64),
        }),
      );
    const current = sessionStorage.getItem(key);
    const read = Storage.prototype.getItem,
      write = Storage.prototype.setItem;
    if (kind.endsWith("failed"))
      vi.spyOn(Storage.prototype, "getItem").mockImplementation(function (
        this: Storage,
        k: string,
      ) {
        if (k === key)
          throw new DOMException("Storage denied", "SecurityError");
        return read.call(this, k);
      });
    if (kind === "both-failed")
      vi.spyOn(Storage.prototype, "setItem").mockImplementation(function (
        this: Storage,
        k: string,
        v: string,
      ) {
        if (k === key)
          throw new DOMException("Storage denied", "SecurityError");
        return write.call(this, k, v);
      });
    await click("Retry reconstructed save");
    if (kind === "same") await waitFor(() => expect(posts()).toHaveLength(2));
    else await screen.findByText(/Recovery data changed or is unreadable/);
    vi.restoreAllMocks();
    const count = posts().length,
      preserved = sessionStorage.getItem(key) === current,
      exact = count === 2 && posts()[1].init.body === posts()[0].init.body;
    expect(preserved).toBe(true);
    expect(count).toBe(kind === "same" ? 2 : 1);
    if (kind === "same") expect(exact).toBe(true);
  },
);
it.each([
  "held-healthy-expired",
  "held-quota-fresh",
  "held-quota-expired",
  "lost-quota-expired",
])(
  "keeps prior child ownership on focus across a delayed write %s",
  async (kind) => {
    mode = "saved";
    const reply = deferred(),
      write = Storage.prototype.setItem;
    if (kind.includes("quota"))
      vi.spyOn(Storage.prototype, "setItem").mockImplementation(function (
        this: Storage,
        k: string,
        v: string,
      ) {
        if (k.startsWith("creative.saved-child.v1:"))
          throw new DOMException("out of storage", "QuotaExceededError");
        return write.call(this, k, v);
      });
    await mount((path, init) =>
      path.endsWith("/variants") && init.method === "POST"
        ? reply.promise
        : undefined,
    );
    await beginSlideEdit();
    await click("Save as new variant");
    await waitFor(() => expect(posts()).toHaveLength(1));
    const uncertain = kind.startsWith("lost");
    if (uncertain) {
      await act(async () => reply.reject(Error("lost")));
      await screen.findByRole("button", { name: "Retry earlier save" });
    }
    if (kind.endsWith("expired")) expireSlideClock();
    const readsBefore = calls.filter(
      ({ path, init }) => path.endsWith("/variants") && init.method !== "POST",
    ).length;
    await act(async () => window.dispatchEvent(new Event("focus")));
    await waitFor(() =>
      expect(
        calls.filter(
          ({ path, init }) =>
            path.endsWith("/variants") && init.method !== "POST",
        ).length,
      ).toBeGreaterThan(readsBefore),
    );
    await waitFor(() =>
      expect(
        screen.queryByText(
          "Checking the saved parent before restoring slide edits.",
        ),
      ).toBeNull(),
    );
    const resume = screen.queryByRole("button", {
      name: "Resume selected variant inputs",
    }) as HTMLButtonElement | null;
    const offered = !!resume && !resume.disabled;
    if (offered) {
      await beginSlideEdit();
      if (
        !(
          screen.getByRole("button", {
            name: "Save as new variant",
          }) as HTMLButtonElement
        ).disabled
      )
        await click("Save as new variant");
      await act(async () => {});
    }
    const count = posts().length;
    if (!uncertain) await act(async () => reply.reject(Error("lost")));
    expect(count).toBe(1);
  },
);

it("requires a fresh settled read and explicit separate-copy review after quota-backed payload expiry", async () => {
  mode = "saved";
  const nativeSet = Storage.prototype.setItem;
  vi.spyOn(Storage.prototype, "setItem").mockImplementation(function (
    this: Storage,
    key: string,
    value: string,
  ) {
    if (key.startsWith("creative.saved-child.v1:"))
      throw new DOMException("quota", "QuotaExceededError");
    return nativeSet.call(this, key, value);
  });
  await mount((path, init) =>
    path.endsWith("/variants") && init.method === "POST"
      ? Promise.reject(Error("lost"))
      : undefined,
  );
  await beginSlideEdit();
  await click("Save as new variant");
  await screen.findByRole("button", { name: "Retry earlier save" });
  const first = JSON.parse(String(posts()[0].init.body));
  expireSlideClock();
  await act(async () => window.dispatchEvent(new Event("focus")));
  await screen.findByText(
    /earlier child save is unresolved and its local text is unavailable/,
  );
  await waitFor(() =>
    expect(
      screen.getByRole("button", {
        name: "Start a new parent copy after review",
      }),
    ).toBeTruthy(),
  );
  expect(
    screen.queryByRole("button", { name: "Resume selected variant inputs" }),
  ).toBeNull();
  expect(posts()).toHaveLength(1);
  fireEvent.click(
    screen.getByRole("checkbox", {
      name: /I reviewed the saved variants and understand another copy/,
    }),
  );
  await click("Start a new parent copy after review");
  expect(posts()).toHaveLength(1);
  await click("Resume selected variant inputs");
  await screen.findByLabelText("Slide 1 text");
  fireEvent.change(screen.getByLabelText("Slide 1 text"), {
    target: { value: "Deliberate separate copy" },
  });
  await click("Save as new variant");
  await waitFor(() => expect(posts()).toHaveLength(2));
  expect(JSON.parse(String(posts()[1].init.body)).creationId).not.toBe(
    first.creationId,
  );
});
it("does not evict a quota-failed child fence while other unsent slide drafts use the bounded cache", async () => {
  mode = "saved";
  const nativeSet = Storage.prototype.setItem;
  vi.spyOn(Storage.prototype, "setItem").mockImplementation(function (
    this: Storage,
    key: string,
    value: string,
  ) {
    if (key.startsWith("creative.saved-child.v1:"))
      throw new DOMException("quota", "QuotaExceededError");
    return nativeSet.call(this, key, value);
  });
  const view = await mount((path, init) =>
    path.endsWith("/variants") && init.method === "POST"
      ? Promise.reject(Error("lost"))
      : undefined,
  );
  await beginSlideEdit();
  await click("Save as new variant");
  await screen.findByRole("button", { name: "Retry earlier save" });
  const first = variant;
  for (let n = 0; n < 5; n++) {
    variant = { ...originalVariant(), id: id(80 + n) };
    view.rerender(tree());
    await beginSlideEdit();
  }
  variant = first;
  view.rerender(tree());
  await act(async () => window.dispatchEvent(new Event("focus")));
  await waitFor(() =>
    expect(
      screen.queryByText(
        "Checking the saved parent before restoring slide edits.",
      ),
    ).toBeNull(),
  );
  expect(
    screen.queryByRole("button", { name: "Resume selected variant inputs" }),
  ).toBeNull();
  expect(posts()).toHaveLength(1);
});

it.each(["removed", "changed", "unreadable"])(
  "checks the marker again after asynchronous fingerprinting: %s",
  async (state) => {
    mode = "saved";
    await mount((path, init) =>
      path.endsWith("/variants") && init.method === "POST"
        ? Promise.reject(Error("lost"))
        : undefined,
    );
    await beginSlideEdit();
    await click("Save as new variant");
    await screen.findByRole("button", { name: "Retry earlier save" });
    const key = sessionStorage.key(0);
    if (!key) throw Error("Missing marker");
    const raw = sessionStorage.getItem(key);
    if (!raw) throw Error("Missing receipt");
    await refresh();
    await screen.findByRole("button", { name: "Retry reconstructed save" });
    const held = deferred<ArrayBuffer>();
    let fingerprint: ArrayBuffer | undefined;
    const realDigest = crypto.subtle.digest.bind(crypto.subtle);
    vi.spyOn(crypto.subtle, "digest").mockImplementationOnce(
      async (algorithm, data) => {
        fingerprint = await realDigest(algorithm, data);
        return held.promise;
      },
    );
    await click("Retry reconstructed save");
    await waitFor(() => expect(fingerprint).toBeDefined());
    if (state === "removed") sessionStorage.removeItem(key);
    if (state === "changed")
      sessionStorage.setItem(
        key,
        JSON.stringify({
          ...JSON.parse(raw),
          creationId: id(72),
          requestHash: "e".repeat(64),
        }),
      );
    const expected = sessionStorage.getItem(key),
      realGet = Storage.prototype.getItem;
    const spy =
      state === "unreadable"
        ? vi.spyOn(Storage.prototype, "getItem").mockImplementation(function (
            this: Storage,
            name: string,
          ) {
            if (name === key) throw new DOMException("denied", "SecurityError");
            return realGet.call(this, name);
          })
        : undefined;
    const digest = fingerprint;
    if (!digest) throw Error("Missing fingerprint");
    await act(async () => held.resolve(digest));
    await screen.findByText(/Recovery data changed or is unreadable/);
    spy?.mockRestore();
    expect(posts()).toHaveLength(1);
    expect(sessionStorage.getItem(key)).toBe(expected);
  },
);

const variantReads = () =>
  calls.filter(
    ({ path, init }) => path.endsWith("/variants") && init.method !== "POST",
  ).length;
it.each(["uncommitted", "committed"])(
  "Refresh earlier child readback on the originating mount fetches current variants %s",
  async (outcome) => {
    mode = "saved";
    let saved: ReturnType<typeof child> | undefined;
    await mount((path, init) => {
      if (path.endsWith("/variants") && init.method === "POST") {
        saved = child(JSON.parse(String(init.body)));
        return Promise.reject(Error("uncertain"));
      }
      if (path.endsWith("/variants"))
        return ok({
          variants: [
            listed(variant),
            ...(saved && outcome === "committed" ? [listed(saved)] : []),
          ],
        });
    });
    await beginSlideEdit();
    await click("Save as new variant");
    await screen.findByRole("button", { name: "Retry earlier save" });
    const before = variantReads();
    await click("Refresh earlier child readback");

    expect(posts()).toHaveLength(1);
    await waitFor(() => expect(variantReads()).toBeGreaterThan(before));
    await screen.findByRole("button", {
      name:
        outcome === "committed"
          ? "Earlier save found; review a separate copy first"
          : "Retry earlier save",
    });
    expect(posts()).toHaveLength(1);
  },
);
it.each(["absent", "now committed", "failed then successful"])(
  "retains later reconstructed edits on manual readback after same-scope focus %s",
  async (result) => {
    mode = "saved";
    let saved: ReturnType<typeof child> | undefined,
      phase = 0;
    await mount((path, init) => {
      if (path.endsWith("/variants") && init.method === "POST") {
        saved = child(JSON.parse(String(init.body)));
        return Promise.reject(Error("uncertain"));
      }
      if (path.endsWith("/variants")) {
        if (phase === 1 && result === "failed then successful")
          return Promise.reject(Error("offline"));
        return ok({
          variants: [
            listed(variant),
            ...(saved && phase > 0 && result === "now committed"
              ? [listed(saved)]
              : []),
          ],
        });
      }
    });
    await beginSlideEdit();
    await click("Save as new variant");
    await screen.findByRole("button", { name: "Retry earlier save" });
    await refresh();
    await screen.findByRole("button", { name: "Retry reconstructed save" });
    const field = screen.getByLabelText("Slide 1 text") as HTMLTextAreaElement;
    const newCard = "Retain my newer unsaved card";
    expect(field.disabled).toBe(false);
    fireEvent.change(field, { target: { value: newCard } });
    expect(field.value).toBe(newCard);
    const before = variantReads();
    phase = 1;
    await click("Refresh earlier child readback");

    if (result === "failed then successful") {
      await screen.findByRole("button", {
        name: "Retry recovered slide readback",
      });
      expect(
        (screen.getByLabelText("Recovered slide 1 text") as HTMLTextAreaElement)
          .value,
      ).toBe(newCard);
      phase = 2;
      await click("Retry recovered slide readback");
    }
    const after = (
      (await screen.findByLabelText("Slide 1 text")) as HTMLTextAreaElement
    ).value;
    expect(variantReads()).toBeGreaterThan(before);
    expect(posts()).toHaveLength(1);
    expect(after).toBe(newCard);
  },
);

it.each([
  "fresh",
  "delayed",
  "delayed after another focus",
  "late from previous session",
])("does not roll back newer reconstructed card through %s", async (phase) => {
  mode = "saved";
  const gate = deferred();
  let slow = false;
  await mount((path, init) => {
    if (path.endsWith("/variants") && init.method === "POST")
      return Promise.reject(Error("uncertain"));
    if (path.endsWith("/variants") && slow) return gate.promise;
  });
  await beginSlideEdit();
  await click("Save as new variant");
  await screen.findByRole("button", { name: "Retry earlier save" });
  await refresh();
  await screen.findByRole("button", { name: "Retry reconstructed save" });
  const newCard = "New card edited before another read";
  fireEvent.change(screen.getByLabelText("Slide 1 text"), {
    target: { value: newCard },
  });
  if (phase === "fresh") await refresh("online");
  else {
    slow = true;
    await click("Refresh earlier child readback");
    await screen.findByText(
      "Checking the saved parent before restoring slide edits.",
    );
    slow = false;
    if (phase === "delayed after another focus") await refresh("online");
    if (phase === "late from previous session") {
      auth.sessionId = "new-owner-session";
      await act(async () => window.dispatchEvent(new Event("focus")));
    }
    await act(async () => gate.resolve(ok({ variants: [listed(variant)] })));
  }
  const after =
    phase === "late from previous session"
      ? screen.queryByLabelText("Slide 1 text")
      : await screen.findByLabelText("Slide 1 text");
  expect(posts()).toHaveLength(1);
  if (phase === "late from previous session") expect(after).toBeNull();
  else expect((after as HTMLTextAreaElement).value).toBe(newCard);
});

it.each(["different-session", "marker-changed", "unchanged"])(
  "prevents a competing manual read while preparing the reconstructed child and rechecks %s",
  async (scenario) => {
    mode = "saved";
    await mount((path, init) =>
      path.endsWith("/variants") && init.method === "POST"
        ? Promise.reject(Error("uncertain"))
        : undefined,
    );
    await beginSlideEdit();
    await click("Save as new variant");
    await screen.findByRole("button", { name: "Retry earlier save" });
    await refresh();
    await screen.findByRole("button", { name: "Retry reconstructed save" });
    const held = deferred<ArrayBuffer>();
    const digest = crypto.subtle.digest.bind(crypto.subtle);
    let actual: ArrayBuffer | undefined;
    vi.spyOn(crypto.subtle, "digest").mockImplementationOnce(
      async (algorithm, data) => {
        actual = await digest(algorithm, data);
        return held.promise;
      },
    );
    await click("Retry reconstructed save");
    await waitFor(() => expect(actual).toBeDefined());
    const action = screen.getByRole("button", {
      name: "Refresh earlier child readback",
    }) as HTMLButtonElement;
    expect(action.disabled).toBe(true);
    const reads = variantReads();
    fireEvent.click(action);
    expect(variantReads()).toBe(reads);
    if (scenario === "marker-changed") {
      const key = sessionStorage.key(0);
      if (!key) throw Error("Expected save marker");
      const raw = sessionStorage.getItem(key);
      if (!raw) throw Error("Expected marker bytes");
      sessionStorage.setItem(
        key,
        JSON.stringify({
          ...JSON.parse(raw),
          creationId: id(62),
          requestHash: "f".repeat(64),
        }),
      );
    }
    if (scenario === "different-session") {
      auth.sessionId = "different-user-session";
      await act(async () => window.dispatchEvent(new Event("focus")));
    }
    expect(posts()).toHaveLength(1);
    const fingerprint = actual;
    if (!fingerprint) throw Error("missing fingerprint");
    await act(async () => held.resolve(fingerprint));
    if (scenario === "unchanged") {
      await waitFor(() => expect(posts()).toHaveLength(2));
      expect(posts()[1].init.body).toBe(posts()[0].init.body);
    } else expect(posts()).toHaveLength(1);
  },
);
it.each(["originating mount", "after focus"])(
  "respects a deliberate recovered draft exit after marker removal and settled read on %s",
  async (phase) => {
    mode = "saved";
    await mount((path, init) =>
      path.endsWith("/variants") && init.method === "POST"
        ? Promise.reject(Error("uncertain"))
        : undefined,
    );
    await beginSlideEdit();
    await click("Save as new variant");
    await screen.findByRole("button", { name: "Retry earlier save" });
    if (phase === "after focus") await refresh();
    const key = sessionStorage.key(0);
    if (!key) throw Error("Missing marker");
    sessionStorage.removeItem(key);
    await click("Refresh earlier child readback");
    await screen.findByLabelText("Recovered slide 1 text");
    await click("Retry recovered slide readback");
    await screen.findByLabelText("Recovered slide 1 text");
    const reviewed = screen.getByRole("checkbox", {
      name: /I reviewed the current saved variants/,
    }) as HTMLInputElement;
    if (!reviewed.disabled) fireEvent.click(reviewed);
    const discard = screen.getByRole("button", {
      name: "Discard recovered slide edits",
    }) as HTMLButtonElement;
    expect(discard.disabled).toBe(false);
    await click("Discard recovered slide edits");
    await act(async () => {});
    const stillBlocked = !!screen.queryByLabelText("Recovered slide 1 text");
    expect(posts()).toHaveLength(1);
    expect(stillBlocked).toBe(false);
  },
);

it.each(["unchanged", "advanced"])(
  "keeps a rejected slide language blocked through workspace focus with an %s default",
  async (state) => {
    let advanced = false;
    await mount((path, init) => {
      if (path.endsWith("/preferences") && advanced)
        return ok({ workspace: { language: "French", version: 2 } });
      if (path.endsWith("/creatives") && init.method === "POST")
        return ok({ creative });
      if (path.endsWith("/variants") && init.method === "POST")
        return Response.json(
          {
            error: {
              code: "CONFLICT",
              message: "Workspace writing language changed.",
              requestId: "controlled",
            },
          },
          { status: 409 },
        );
      if (path.endsWith("/variants")) return ok({ variants: [] });
    });
    await initializedBuilder();
    await click("Save draft");
    await screen.findByRole("button", { name: "Reload writing language" });
    expect(posts()).toHaveLength(1);
    advanced = state === "advanced";
    await refresh();
    await waitFor(() =>
      expect(screen.getByLabelText("Slide 1 text")).toHaveProperty(
        "disabled",
        false,
      ),
    );
    expect(screen.getByLabelText("Slide 1 text")).toHaveProperty(
      "value",
      "Unsaved private card\n  exact",
    );
    expect(initialSaver().disabled).toBe(true);
    await click("Save draft");
    expect(posts()).toHaveLength(1);
    if (advanced) {
      await screen.findByRole("button", {
        name: "Use current workspace default",
      });
      await click("Use current workspace default");
      await waitFor(() => expect(initialSaver().disabled).toBe(false));
      await click("Save draft");
      expect(posts()).toHaveLength(2);
      expect(
        JSON.parse(String(posts()[1].init.body)).languagePreference,
      ).toEqual({ language: "fr", version: 2 });
    } else {
      expect(
        screen.queryByRole("button", { name: "Use current workspace default" }),
      ).toBeNull();
      await screen.findByRole("button", { name: "Reload writing language" });
    }
  },
);
