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
import { hashCreativeInput } from "../application/creative-service";
import { createVariantSchema } from "../domain/contracts";
import {
  staticTextDraftCapability,
  staticTextStyles,
} from "../domain/static-text-draft";
import {
  canonicalCreationJson,
  variantCreationIntent,
} from "../domain/variant-creation";
import {
  parseSavedVariantInput,
  SavedVariantInputs,
} from "./saved-variant-inputs";
import { StudioBuilder } from "./studio-builder";

const h = vi.hoisted(() => ({
  request: vi.fn(),
  epoch: 0,
  fresh: true,
  session: "static-session",
  actor: "b1000000-0000-4000-8000-000000000002",
  workspace: "b1000000-0000-4000-8000-000000000001",
  generation: 1,
  support: true,
}));
vi.mock("@clerk/nextjs", () => ({
  useAuth: () => ({
    isLoaded: true,
    isSignedIn: true,
    sessionId: h.session,
    userId: h.actor,
  }),
}));
vi.mock("next/navigation", () => ({
  useSearchParams: () => new URLSearchParams(),
}));
vi.mock("next/image", () => ({
  default: ({
    unoptimized: _,
    ...props
  }: ComponentProps<"img"> & { unoptimized?: boolean }) => (
    // biome-ignore lint/performance/noImgElement: controlled Next image.
    <img {...props} alt={props.alt ?? ""} />
  ),
}));
vi.mock("@/modules/creative/client/workspace-client", () => ({
  useWorkspace: () => ({
    status: "ready",
    id: h.workspace,
    actorId: h.actor,
    generation: h.generation,
  }),
  workspaceScopeKey: () => JSON.stringify([h.workspace, h.actor, h.generation]),
  useWorkspaceApi: () => api,
  uploadCreativeMedia: vi.fn(),
}));
vi.mock("./reviewed-brand-recovery", async (importOriginal) => ({
  ...(await importOriginal<typeof import("./reviewed-brand-recovery")>()),
  useBrandRecoveryScope: (journey: string) => {
    const owner = JSON.stringify([h.workspace, h.actor, h.session, h.epoch]);
    return {
      key: owner,
      journey,
      authorized: () =>
        h.fresh &&
        owner === JSON.stringify([h.workspace, h.actor, h.session, h.epoch]),
    };
  },
}));
vi.mock("@/components/fastlane/app", () => ({
  UploadArea: () => <span>Upload controls</span>,
}));
vi.mock("@/components/fastlane/ui", () => ({
  Button: ({
    href,
    children,
    ...props
  }: ComponentProps<"button"> & { href?: string }) =>
    href ? (
      <a href={href}>{children}</a>
    ) : (
      <button type="button" {...props}>
        {children}
      </button>
    ),
  Empty: ({ title }: { title: string }) => <p>{title}</p>,
  PageHeader: ({ title }: { title: string }) => <h1>{title}</h1>,
  Pills: () => null,
}));
const id = (n: number) =>
  `b1000000-0000-4000-8000-${String(n).padStart(12, "0")}`;
const api = { request: h.request, isCurrent: () => h.fresh };
const creative = {
  id: id(3),
  title: "Wall of Text draft",
  formatKey: "wall-of-text",
  modeKey: "image",
  version: 1,
};
const composition = {
  version: 1 as const,
  text: "  Exact text\r\nSecond line  ",
  textStyle: "bold_impact" as const,
};
const parent = () => ({
  id: id(4),
  creativeId: creative.id,
  lifecycle: "draft",
  draftInput: {
    formatKey: "wall-of-text",
    modeKey: "image",
    staticTextComposition: composition,
    media: [],
    sets: [],
  },
  writingLanguage: {
    language: "en" as const,
    source: "workspace" as const,
    version: 1,
  },
  script: null,
});
let rows: Array<Record<string, unknown>> = [];
const notify = vi.fn(),
  onSaved = vi.fn();
const descriptor = () => ({
  formatKey: "wall-of-text",
  modeKey: "image",
  available: false,
  models: [],
  options: [],
  ...(h.support
    ? { draftInput: staticTextDraftCapability("wall-of-text", "image") }
    : {}),
});
beforeEach(() => {
  h.epoch++;
  h.fresh = true;
  h.generation = 1;
  h.support = true;
  h.actor = id(2);
  h.workspace = id(1);
  h.session = "static-session";
  sessionStorage.clear();
  rows = [];
  notify.mockReset();
  onSaved.mockReset();
  h.request.mockReset();
  h.request.mockImplementation(async (path: string, init?: RequestInit) => {
    if (path.endsWith("/capabilities")) return { capabilities: [descriptor()] };
    if (path.includes("/media?")) return { media: [] };
    if (path.includes("/sets?")) return { sets: [] };
    if (path.endsWith("/preferences"))
      return { workspace: { language: "English", version: 1 } };
    if (path.endsWith("/creatives")) return { creative };
    if (path.endsWith(`/creatives/${creative.id}`)) return { creative };
    if (path.endsWith("/variants") && init?.method === "POST") {
      const command = createVariantSchema.parse(JSON.parse(String(init.body)));
      const previous = command.creationId
        ? rows.find((row) => row.id === command.creationId)
        : undefined;
      if (previous) return { variant: previous };
      const writingLanguage = command.languagePreference
        ? {
            source: "workspace",
            language: command.languagePreference.language,
            version: command.languagePreference.version,
          }
        : {
            source: "override",
            language: command.language ?? "en",
            version: null,
          };
      const variant = {
        id: command.creationId ?? id(10 + rows.length),
        creativeId: creative.id,
        parentVariantId: command.parentVariantId ?? null,
        lifecycle: "draft",
        input: command.input,
        writingLanguage,
        script: null,
        inputHash: hashCreativeInput({
          creativeId: creative.id,
          parentVariantId: command.parentVariantId ?? null,
          draftInput: command.input,
          script: command.script ?? null,
          language: writingLanguage.language,
          writingLanguage,
        }),
        ...(command.creationId
          ? {
              creationReceipt: {
                creationId: command.creationId,
                requestHash: createHash("sha256")
                  .update(
                    canonicalCreationJson(
                      variantCreationIntent(
                        { workspaceId: h.workspace, actorId: h.actor },
                        creative.id,
                        command,
                      ),
                    ),
                  )
                  .digest("hex"),
              },
            }
          : {}),
      };
      rows.push(variant);
      return { variant };
    }
    if (path.endsWith("/variants")) return { variants: rows };
    throw Error(`Unexpected controlled request ${path}`);
  });
});
afterEach(() => {
  cleanup();
  vi.restoreAllMocks();
});
const click = async (name: string | RegExp) =>
  act(async () => fireEvent.click(screen.getByRole("button", { name })));
const writes = () =>
  h.request.mock.calls.filter(
    ([path, init]) => path.endsWith("/variants") && init?.method === "POST",
  );
async function start() {
  render(
    <StudioBuilder slug="wall-of-text" notify={notify} onSaved={onSaved} />,
  );
  await screen.findByLabelText("Script or prompt");
  await click("Start separate static text draft");
  await click("Start blank static text draft");
  await screen.findByLabelText("Text on image");
}
it("explicitly starts a source-free exact static draft without converting a legacy prompt", async () => {
  await start();
  expect(screen.getByLabelText("Text on image")).toHaveProperty("value", "");
  expect(screen.queryByLabelText("Script or prompt")).toBeNull();
  expect(screen.queryByText("Upload controls")).toBeNull();
  fireEvent.change(screen.getByLabelText("Text on image"), {
    target: { value: "  Written manually\nNext line  " },
  });
  fireEvent.change(screen.getByLabelText("Post text style"), {
    target: { value: "bold_impact" },
  });
  await click("Save static text draft");
  await waitFor(() => expect(writes()).toHaveLength(1));
  expect(JSON.parse(String(writes()[0][1].body))).toEqual({
    input: {
      formatKey: "wall-of-text",
      modeKey: "image",
      staticTextComposition: {
        version: 1,
        text: "  Written manually\nNext line  ",
        textStyle: "bold_impact",
      },
      media: [],
      sets: [],
    },
    languagePreference: { language: "en", version: 1 },
  });
  await waitFor(() => expect(onSaved).toHaveBeenCalledTimes(1));
});
it("recognizes only an exact typed Wall of Text saved body", () => {
  const saved = parent();
  expect(parseSavedVariantInput(creative, saved)?.input).toEqual(
    saved.draftInput,
  );
});
it("inspects exact saved text and style and resumes without trimming CRLF or adding a script", async () => {
  const saved = parent();
  rows = [{ ...saved, input: saved.draftInput }];
  render(
    <SavedVariantInputs
      api={api}
      creative={creative}
      variant={saved}
      notify={notify}
      onSaved={onSaved}
    />,
  );
  await screen.findByText("Bold impact");
  await click("Resume selected variant inputs");
  await screen.findByLabelText("Text on image");
  await click("Save as new variant");
  await waitFor(() => expect(writes()).toHaveLength(1));
  const command = JSON.parse(String(writes()[0][1].body));
  expect(command.input.staticTextComposition).toEqual(composition);
  expect(command.input).not.toHaveProperty("prompt");
  expect(command).not.toHaveProperty("script");
  expect(command.parentVariantId).toBe(saved.id);
});

function currentTransport() {
  const transport = h.request.getMockImplementation();
  if (!transport) throw Error("Missing controlled transport");
  return transport;
}
function deferred<T>() {
  let resolve!: (value: T) => void;
  let reject!: (reason?: unknown) => void;
  const promise = new Promise<T>((yes, no) => {
    resolve = yes;
    reject = no;
  });
  return { promise, resolve, reject };
}
const view = () => (
  <StudioBuilder slug="wall-of-text" notify={notify} onSaved={onSaved} />
);
it.each(staticTextStyles)(
  "saves an explicitly chosen approved style %s",
  async (style) => {
    await start();
    fireEvent.change(screen.getByLabelText("Post text style"), {
      target: { value: style },
    });
    await click("Save static text draft");
    await waitFor(() => expect(writes()).toHaveLength(1));
    expect(
      JSON.parse(String(writes()[0][1].body)).input.staticTextComposition,
    ).toEqual({ version: 1, text: "", textStyle: style });
    expect(screen.getByText(/incomplete empty text draft/)).toBeTruthy();
  },
);
it("clears an explicit style without inferring a replacement", async () => {
  await start();
  fireEvent.change(screen.getByLabelText("Post text style"), {
    target: { value: "bold_impact" },
  });
  fireEvent.change(screen.getByLabelText("Post text style"), {
    target: { value: "" },
  });
  await click("Save static text draft");
  await waitFor(() => expect(writes()).toHaveLength(1));
  expect(
    JSON.parse(String(writes()[0][1].body)).input.staticTextComposition,
  ).toEqual({ version: 1, text: "" });
});
it("preserves the legacy prompt when the explicit blank switch is cancelled", async () => {
  render(view());
  await screen.findByLabelText("Script or prompt");
  fireEvent.change(screen.getByLabelText("Script or prompt"), {
    target: { value: "Do not convert this" },
  });
  await click("Start separate static text draft");
  expect(writes()).toHaveLength(0);
  expect(screen.getByRole("button", { name: "Save draft" })).toHaveProperty(
    "disabled",
    true,
  );
  await click("Save draft");
  expect(writes()).toHaveLength(0);
  await click("Keep legacy prompt draft");
  expect(screen.getByLabelText("Script or prompt")).toHaveProperty(
    "value",
    "Do not convert this",
  );
  expect(screen.queryByLabelText("Text on image")).toBeNull();
});
it("retries failed discovery without saving or exposing raw errors", async () => {
  h.support = false;
  await start();
  expect(
    screen.getByRole("button", { name: "Save static text draft" }),
  ).toHaveProperty("disabled", true);
  const original = currentTransport();
  let fail = true;
  h.request.mockImplementation((path, init) =>
    path.endsWith("/capabilities") && fail
      ? Promise.reject(Error("private diagnostic"))
      : original(path, init),
  );
  await click("Check static draft support");
  await screen.findByText(/support could not be checked/);
  expect(screen.queryByText("private diagnostic")).toBeNull();
  h.support = true;
  fail = false;
  await click("Retry static draft support");
  await waitFor(() =>
    expect(
      screen.getByRole("button", { name: "Save static text draft" }),
    ).toHaveProperty("disabled", false),
  );
  expect(writes()).toHaveLength(0);
});
it("invalidates supported authoring during a held recheck and failure", async () => {
  await start();
  fireEvent.change(screen.getByLabelText("Text on image"), {
    target: { value: "Retain me" },
  });
  const original = currentTransport(),
    read = deferred<unknown>();
  h.request.mockImplementation((path, init) =>
    path.endsWith("/capabilities") ? read.promise : original(path, init),
  );
  await click("Check static draft support");
  await click("Save static text draft");
  expect(writes()).toHaveLength(0);
  await act(async () => read.reject(Error("offline")));
  expect(screen.getByLabelText("Text on image")).toHaveProperty(
    "value",
    "Retain me",
  );
  expect(
    screen.getByRole("button", { name: "Save static text draft" }),
  ).toHaveProperty("disabled", true);
});
it("retains a held request and private text across same-scope remount without another send", async () => {
  await start();
  fireEvent.change(screen.getByLabelText("Text on image"), {
    target: { value: "Held private words" },
  });
  const original = currentTransport(),
    reply = deferred<unknown>();
  h.request.mockImplementation((path, init) =>
    path.endsWith("/variants") && init?.method === "POST"
      ? reply.promise
      : original(path, init),
  );
  await click("Save static text draft");
  await waitFor(() => expect(writes()).toHaveLength(1));
  expect(screen.getByLabelText("Text on image")).toHaveProperty(
    "disabled",
    true,
  );
  vi.spyOn(Date, "now").mockReturnValue(Date.now() + 16 * 60 * 1000);
  cleanup();
  render(view());
  await screen.findByText(/Recovered static draft/);
  await act(async () => reply.reject(Error("lost")));
  await waitFor(() =>
    expect(
      screen.getByRole("button", { name: "Save static text draft" }),
    ).toHaveProperty("disabled", true),
  );
  expect(writes()).toHaveLength(1);
  expect(screen.getByLabelText("Text on image")).toHaveProperty(
    "value",
    "Held private words",
  );
});
it("requires read and explicit duplicate-risk review after loss, preserving newer text", async () => {
  await start();
  fireEvent.change(screen.getByLabelText("Text on image"), {
    target: { value: "Before send" },
  });
  const original = currentTransport();
  let lose = true;
  h.request.mockImplementation(async (path, init) => {
    const result = await original(path, init);
    if (lose && path.endsWith("/variants") && init?.method === "POST")
      throw Error("lost");
    return result;
  });
  await click("Save static text draft");
  await screen.findByText(/outcome could not be confirmed/);
  fireEvent.change(screen.getByLabelText("Text on image"), {
    target: { value: "Newer local edits" },
  });
  await click("Read current static draft outcome");
  await screen.findByText(/This read cannot prove/);
  expect(screen.getByLabelText("Text on image")).toHaveProperty(
    "value",
    "Newer local edits",
  );
  expect(writes()).toHaveLength(1);
  expect(
    screen.getByRole("button", { name: "Start reviewed separate static copy" }),
  ).toHaveProperty("disabled", true);
  fireEvent.click(screen.getByRole("checkbox"));
  await click("Start reviewed separate static copy");
  lose = false;
  await click("Save static text draft");
  await waitFor(() => expect(writes()).toHaveLength(2));
  expect(
    JSON.parse(String(writes()[1][1].body)).input.staticTextComposition.text,
  ).toBe("Newer local edits");
});
it.each([
  {},
  { id: id(10), creativeId: id(90) },
  { id: id(10), creativeId: creative.id, input: {} },
])("rejects a malformed static acknowledgement %j", async (variant) => {
  await start();
  const original = currentTransport();
  h.request.mockImplementation((path, init) =>
    path.endsWith("/variants") && init?.method === "POST"
      ? Promise.resolve({ variant })
      : original(path, init),
  );
  await click("Save static text draft");
  await screen.findByText(/outcome could not be confirmed/);
  expect(notify).not.toHaveBeenCalled();
  expect(onSaved).not.toHaveBeenCalled();
  expect(
    screen.getByRole("button", { name: "Save static text draft" }),
  ).toHaveProperty("disabled", true);
});
it.each(["actor", "workspace", "session"] as const)(
  "does not restore text across a changed %s",
  async (field) => {
    await start();
    fireEvent.change(screen.getByLabelText("Text on image"), {
      target: { value: "Private A" },
    });
    cleanup();
    h[field] = field === "session" ? "new-session" : id(55);
    render(view());
    await screen.findByLabelText("Script or prompt");
    expect(screen.queryByLabelText("Text on image")).toBeNull();
    expect(writes()).toHaveLength(0);
  },
);
it("keeps saved text inspectable while support closes edits", async () => {
  h.support = false;
  render(
    <SavedVariantInputs
      api={api}
      creative={creative}
      variant={parent()}
      notify={notify}
      onSaved={onSaved}
    />,
  );
  await screen.findByText("Bold impact");
  await click("Resume selected variant inputs");
  expect(screen.getByLabelText("Text on image")).toHaveProperty(
    "disabled",
    true,
  );
  await click("Save as new variant");
  expect(writes()).toHaveLength(0);
});
it.each([
  { prompt: "legacy prompt" },
  { slideComposition: { version: 1, slides: [] } },
  { media: [{ assetId: id(40), version: 1 }] },
  {
    sets: [
      { setId: id(41), version: 1, members: [{ assetId: id(40), version: 1 }] },
    ],
  },
  { options: { captionStyle: "Classic" } },
  { staticTextComposition: { version: 2, text: "no" } },
  { staticTextComposition: { version: 1, text: "no", textStyle: "invented" } },
  { staticTextComposition: { version: 1, text: "no", extra: true } },
  { staticTextComposition: { version: 1, text: "a".repeat(10001) } },
  { staticTextComposition: { version: 1, text: "bad\u0000text" } },
])("rejects incompatible or invalid typed saved fields %j", (patch) => {
  const saved = parent();
  expect(
    parseSavedVariantInput(creative, {
      ...saved,
      draftInput: { ...saved.draftInput, ...patch },
    }),
  ).toBeNull();
});
it("reconciles a lost child on its originating mount without dropping exact text or silently submitting another copy", async () => {
  const saved = parent();
  rows = [{ ...saved, input: saved.draftInput }];
  render(
    <SavedVariantInputs
      api={api}
      creative={creative}
      variant={saved}
      notify={notify}
      onSaved={onSaved}
    />,
  );
  await click("Resume selected variant inputs");
  await waitFor(() =>
    expect(
      screen.getByRole("button", { name: "Save as new variant" }),
    ).toHaveProperty("disabled", false),
  );
  fireEvent.change(screen.getByLabelText("Text on image"), {
    target: { value: "  Child local text\nNext  " },
  });
  const original = currentTransport();
  h.request.mockImplementation(async (path, init) => {
    const reply = await original(path, init);
    if (path.endsWith("/variants") && init?.method === "POST")
      throw Error("reply lost after commit");
    return reply;
  });
  await click("Save as new variant");
  await screen.findByText(/earlier save outcome is unknown/);
  await click("Reload saved variants");
  await waitFor(() =>
    expect(screen.queryByText(/Checking the saved parent/)).toBeNull(),
  );
  expect(writes()).toHaveLength(1);
  expect(screen.getByLabelText("Text on image")).toHaveProperty(
    "value",
    "  Child local text\nNext  ",
  );
  expect(
    screen.getByRole("button", { name: /Earlier save found/ }),
  ).toHaveProperty("disabled", true);
  expect(
    [...Array(sessionStorage.length)]
      .map((_, i) => sessionStorage.getItem(sessionStorage.key(i) ?? ""))
      .join(" "),
  ).not.toContain("Child local text");
});
it("keeps initial text and duplicate guard when outcome read fails", async () => {
  await start();
  fireEvent.change(screen.getByLabelText("Text on image"), {
    target: { value: "Keep despite read failure" },
  });
  const original = currentTransport();
  h.request.mockImplementation(async (path, init) => {
    if (path.endsWith("/variants") && init?.method !== "POST")
      throw Error("read failed");
    const reply = await original(path, init);
    if (path.endsWith("/variants") && init?.method === "POST")
      throw Error("lost");
    return reply;
  });
  await click("Save static text draft");
  await screen.findByText(/outcome could not be confirmed/);
  await click("Read current static draft outcome");
  await screen.findByText(/current saved drafts could not be read/);
  expect(screen.getByLabelText("Text on image")).toHaveProperty(
    "value",
    "Keep despite read failure",
  );
  expect(screen.queryByRole("checkbox")).toBeNull();
  expect(writes()).toHaveLength(1);
});
it("preserves the exact child retry while withdrawn support blocks dispatch", async () => {
  const saved = parent();
  rows = [{ ...saved, input: saved.draftInput }];
  render(
    <SavedVariantInputs
      api={api}
      creative={creative}
      variant={saved}
      notify={notify}
      onSaved={onSaved}
    />,
  );
  await click("Resume selected variant inputs");
  await waitFor(() =>
    expect(
      screen.getByRole("button", { name: "Save as new variant" }),
    ).toHaveProperty("disabled", false),
  );
  const original = currentTransport();
  let lose = true;
  h.request.mockImplementation(async (path, init) => {
    const reply = await original(path, init);
    if (lose && path.endsWith("/variants") && init?.method === "POST")
      throw Error("lost");
    return reply;
  });
  await click("Save as new variant");
  await screen.findByText(/earlier save outcome is unknown/);
  h.support = false;
  await click("Check static draft support");
  await click("Retry earlier save");
  expect(writes()).toHaveLength(1);
  h.support = true;
  await click("Check static draft support");
  await screen.findByText(/Static text draft authoring supported/);
  lose = false;
  await click("Retry earlier save");
  await waitFor(() => expect(writes()).toHaveLength(2));
  expect(writes()[1][1].body).toBe(writes()[0][1].body);
  expect(rows).toHaveLength(2);
  await waitFor(() => expect(onSaved).toHaveBeenCalledTimes(1));
});
it("ignores a late initial acknowledgement after leaving the actor", async () => {
  await start();
  const original = currentTransport(),
    reply = deferred<unknown>();
  let body: RequestInit | undefined;
  h.request.mockImplementation((path, init) => {
    if (path.endsWith("/variants") && init?.method === "POST") {
      body = init;
      return reply.promise;
    }
    return original(path, init);
  });
  await click("Save static text draft");
  await waitFor(() => expect(writes()).toHaveLength(1));
  cleanup();
  h.actor = id(66);
  render(view());
  await screen.findByLabelText("Script or prompt");
  await act(async () =>
    reply.resolve(
      await original(
        `/api/workspaces/:workspaceId/creative/creatives/${creative.id}/variants`,
        body,
      ),
    ),
  );
  expect(notify).not.toHaveBeenCalled();
  expect(onSaved).not.toHaveBeenCalled();
  expect(screen.queryByLabelText("Text on image")).toBeNull();
});
it("keeps a legacy saved Wall of Text prompt and script unchanged", () => {
  const saved = parent();
  const legacy = {
    ...saved,
    draftInput: {
      formatKey: "wall-of-text",
      modeKey: "image",
      prompt: "  old text\r\n  ",
      options: { captionStyle: "Classic" },
      media: [],
      sets: [],
    },
    script: { language: "en", body: { text: "  old script\r\n  " } },
  };
  expect(parseSavedVariantInput(creative, legacy)).toEqual({
    input: legacy.draftInput,
    language: "en",
    script: "  old script\r\n  ",
  });
});

it.each(["same default", "new default", "override", "reviewed"] as const)(
  "keeps a rejected static writing language blocked until deliberate review or override with %s",
  async (scenario) => {
    const { ApiError } = await import("@/lib/client/api-fetch");
    await start();
    const original = currentTransport();
    let version = 1;
    h.request.mockImplementation(async (path: string, init?: RequestInit) => {
      if (path.endsWith("/preferences"))
        return {
          workspace: {
            language: version === 1 ? "English" : "French",
            version,
          },
        };
      if (
        path.endsWith("/variants") &&
        init?.method === "POST" &&
        writes().length === 1
      )
        throw new ApiError(
          "CONFLICT",
          "Workspace writing language changed.",
          409,
        );
      return original(path, init);
    });
    await click("Save static text draft");
    await screen.findByRole("button", { name: "Reload writing language" });
    expect(JSON.parse(String(writes()[0][1].body)).languagePreference).toEqual({
      language: "en",
      version: 1,
    });
    const text = "Newer text after rejected default";
    fireEvent.change(screen.getByLabelText("Text on image"), {
      target: { value: text },
    });
    const save = () =>
      screen.getByRole("button", { name: "Save static text draft" });
    const review = () =>
      screen.queryByRole("button", {
        name: "Use reviewed current writing language",
      });
    expect(save()).toHaveProperty("disabled", true);
    if (scenario !== "same default") version = 2;
    if (scenario === "same default" || scenario === "new default") {
      cleanup();
      h.generation++;
      render(view());
      await screen.findByText(/Recovered static draft/);
      await waitFor(() =>
        expect(screen.getByLabelText("Text on image")).toHaveProperty(
          "disabled",
          false,
        ),
      );
      expect(screen.getByLabelText("Text on image")).toHaveProperty(
        "value",
        text,
      );
      await click("Save static text draft");
      expect(writes()).toHaveLength(1);
      expect(save()).toHaveProperty("disabled", true);
      if (scenario === "same default") expect(review()).toBeNull();
      return;
    }
    await click("Reload writing language");
    await screen.findByRole("button", {
      name: "Use reviewed current writing language",
    });
    if (scenario === "override") {
      fireEvent.change(screen.getByLabelText("Static draft language"), {
        target: { value: "de" },
      });
      expect(review()).toBeNull();
    } else {
      expect(save()).toHaveProperty("disabled", true);
      await click("Use reviewed current writing language");
    }
    await click("Save static text draft");
    await waitFor(() => expect(writes()).toHaveLength(2));
    const command = JSON.parse(String(writes()[1][1].body));
    expect(command.input.staticTextComposition.text).toBe(text);
    if (scenario === "override") {
      expect(command.language).toBe("de");
      expect(command).not.toHaveProperty("languagePreference");
    } else {
      expect(command.languagePreference).toEqual({
        language: "fr",
        version: 2,
      });
    }
  },
);
