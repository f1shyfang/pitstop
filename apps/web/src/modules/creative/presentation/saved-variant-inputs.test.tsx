// @vitest-environment jsdom
import { createHash } from "node:crypto";
import {
  act,
  cleanup,
  fireEvent,
  render,
  screen,
  waitFor,
  within,
} from "@testing-library/react";
import type { ComponentProps } from "react";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import { ApiError } from "@/lib/client/api-fetch";
import { createVariantSchema } from "../domain/contracts";
import {
  canonicalCreationJson,
  variantCreationIntent,
} from "../domain/variant-creation";
import {
  parseSavedVariantInput,
  SavedVariantInputs,
  SavedVariantSession,
} from "./saved-variant-inputs";

const h = vi.hoisted(() => ({
  workspace: {
    status: "ready",
    id: "workspace-a",
    actorId: "actor-a",
    generation: 1,
  },
  auth: { sessionId: "session-a", isLoaded: true, isSignedIn: true },
  fresh: true,
}));
vi.mock("@clerk/nextjs", () => ({ useAuth: () => h.auth }));
vi.mock("../client/workspace-client", () => ({
  useWorkspace: () => h.workspace,
  workspaceScopeKey: (value: typeof h.workspace) => JSON.stringify(value),
}));
// These legacy standalone controls have no mounted Identity provider. Recovery
// authority stays closed; the real provider bridge has its own mounted suite.
vi.mock("./reviewed-brand-recovery", async (importOriginal) => ({
  ...(await importOriginal<typeof import("./reviewed-brand-recovery")>()),
  useBrandRecoveryScope: () => ({
    key: "standalone-saved-inputs",
    journey: "test",
    authorized: () => false,
  }),
}));
vi.mock("next/image", () => ({
  default: ({
    unoptimized: _unoptimized,
    ...props
  }: ComponentProps<"img"> & { unoptimized?: boolean }) => {
    // biome-ignore lint/performance/noImgElement: controlled next/image lifecycle fixture
    return <img {...props} alt={props.alt ?? ""} />;
  },
}));
const first = "10000000-0000-4000-8000-000000000001",
  second = "10000000-0000-4000-8000-000000000002",
  setId = "10000000-0000-4000-8000-000000000003";
const creative = {
  id: "20000000-0000-4000-8000-000000000001",
  title: "Saved slideshow",
  formatKey: "slideshow",
  modeKey: "slideshow",
};
function variant() {
  return {
    id: "30000000-0000-4000-8000-000000000001",
    creativeId: creative.id,
    lifecycle: "draft",
    draftInput: {
      formatKey: "slideshow",
      modeKey: "slideshow",
      prompt: "Original prompt",
      options: { captionStyle: "Outline", language: "de", mentionBrand: false },
      media: [],
      sets: [
        {
          setId,
          version: 7,
          members: [
            { assetId: second, version: 4 },
            { assetId: first, version: 2 },
          ],
        },
      ],
    },
    script: { language: "de", body: { text: "Original separate script" } },
  };
}
function childResult(init?: RequestInit, id = creative.id) {
  const command = createVariantSchema.parse(JSON.parse(String(init?.body)));
  return {
    variant: {
      id: command.creationId,
      creativeId: id,
      parentVariantId: command.parentVariantId,
      creationReceipt: {
        creationId: command.creationId,
        requestHash: createHash("sha256")
          .update(
            canonicalCreationJson(
              variantCreationIntent(
                { workspaceId: h.workspace.id, actorId: h.workspace.actorId },
                id,
                command,
              ),
            ),
          )
          .digest("hex"),
      },
    },
  };
}
function setup(saved = variant()) {
  const request = vi.fn<(path: string, init?: RequestInit) => Promise<unknown>>(
    async (_path, init) =>
      init?.method === "POST"
        ? childResult(init)
        : {
            media: {
              id: second,
              version: 4,
              status: "ready",
              mediaType: "image",
              mimeType: "image/png",
            },
          },
  );
  return {
    api: { request, isCurrent: () => h.fresh } as never,
    request,
    creative,
    variant: saved,
    onSaved: vi.fn(),
    notify: vi.fn(),
  };
}
const click = (name: string) =>
  fireEvent.click(screen.getByRole("button", { name }));
beforeEach(() => {
  sessionStorage.clear();
  h.fresh = true;
  h.auth = { sessionId: "session-a", isLoaded: true, isSignedIn: true };
  h.workspace = {
    status: "ready",
    id: "workspace-a",
    actorId: "actor-a",
    generation: 1,
  };
});
afterEach(cleanup);
it("requires an explicit language for inconsistent legacy scripts and options", async () => {
  const original = variant();
  original.draftInput.options.language = "fr";
  const p = setup(original);
  render(<SavedVariantInputs {...p} />);
  click("Resume selected variant inputs");
  expect(screen.getByText(/Saved writing languages disagree/)).toBeTruthy();
  expect(
    screen.getByRole("button", { name: "Save as new variant" }),
  ).toHaveProperty("disabled", true);
  click("Save as new variant");
  expect(p.request).not.toHaveBeenCalled();
  fireEvent.change(screen.getByLabelText("Saved option language"), {
    target: { value: "fr" },
  });
  click("Save as new variant");
  await waitFor(() => expect(p.onSaved).toHaveBeenCalledTimes(1));
  const body = JSON.parse(String(p.request.mock.calls[0][1]?.body));
  expect(body).toMatchObject({
    language: "fr",
    script: "Original separate script",
    input: { options: { language: "fr" } },
  });
  expect(createVariantSchema.safeParse(body).success).toBe(true);
  expect(original.script.language).toBe("de");
});
it("edits one language for both option and script when making a child", async () => {
  const saved = variant();
  saved.script.language = "fr";
  saved.draftInput.options.language = "fr";
  const p = setup(saved);
  render(<SavedVariantInputs {...p} />);
  click("Resume selected variant inputs");
  fireEvent.change(screen.getByLabelText("Saved option language"), {
    target: { value: "es" },
  });
  click("Save as new variant");
  await waitFor(() => expect(p.onSaved).toHaveBeenCalledTimes(1));
  const body = JSON.parse(String(p.request.mock.calls[0][1]?.body));
  expect(body).toMatchObject({
    language: "es",
    input: { options: { language: "es" } },
  });
  expect(createVariantSchema.safeParse(body).success).toBe(true);
  expect(saved.script.language).toBe("fr");
  expect(saved.draftInput.options.language).toBe("fr");
});
it.each([false, true])(
  "preserves a scriptless receipt without introducing unsupported options, edited=%s",
  async (edit) => {
    const p = setup();
    const saved = {
      ...p.variant,
      script: null,
      writingLanguage: {
        language: "fr",
        source: "workspace",
        version: 7,
      } as const,
      draftInput: {
        ...p.variant.draftInput,
        options: { captionStyle: "Classic" },
      },
    };
    render(<SavedVariantInputs {...p} variant={saved} />);
    expect(
      screen.getByText(/Saved writing language.*fr.*workspace.*7/i),
    ).toBeTruthy();
    click("Resume selected variant inputs");
    expect(screen.getByLabelText("Revision language")).toHaveProperty(
      "value",
      "fr",
    );
    if (edit)
      fireEvent.change(screen.getByLabelText("Revision language"), {
        target: { value: "es" },
      });
    click("Save as new variant");
    await waitFor(() => expect(p.onSaved).toHaveBeenCalledTimes(1));
    const body = JSON.parse(String(p.request.mock.calls[0][1]?.body));
    expect(body).toEqual({
      creationId: expect.any(String),
      parentVariantId: saved.id,
      input: saved.draftInput,
      language: edit ? "es" : "fr",
    });
    expect(createVariantSchema.safeParse(body).success).toBe(true);
  },
);
it("carries a legacy option forward without creating a script", async () => {
  const p = setup();
  const saved = { ...p.variant, script: null };
  render(<SavedVariantInputs {...p} variant={saved} />);
  click("Resume selected variant inputs");
  click("Save as new variant");
  await waitFor(() => expect(p.onSaved).toHaveBeenCalledTimes(1));
  const body = JSON.parse(String(p.request.mock.calls[0][1]?.body));
  expect(body).toEqual({
    creationId: expect.any(String),
    parentVariantId: saved.id,
    input: saved.draftInput,
    language: saved.draftInput.options.language,
  });
  expect(createVariantSchema.safeParse(body).success).toBe(true);
});
it("inspects exact saved set order without fetching unopened previews and resumes only on request", async () => {
  const p = setup();
  render(<SavedVariantInputs {...p} />);
  expect(p.request).not.toHaveBeenCalled();
  expect(
    within(screen.getByRole("list", { name: `Saved members ${setId}` }))
      .getAllByRole("listitem")
      .map((item) => item.textContent),
  ).toEqual([
    expect.stringContaining(`Media ${second} · version 4`),
    expect.stringContaining(`Media ${first} · version 2`),
  ]);
  expect(screen.queryByLabelText("Resumed prompt")).toBeNull();
  click("Resume selected variant inputs");
  expect(screen.getByLabelText("Resumed prompt")).toHaveProperty(
    "value",
    "Original prompt",
  );
  expect(screen.getByLabelText("Resumed script")).toHaveProperty(
    "value",
    "Original separate script",
  );
  fireEvent.change(screen.getByLabelText("Resumed prompt"), {
    target: { value: "Edited prompt" },
  });
  click("Save as new variant");
  await waitFor(() => expect(p.onSaved).toHaveBeenCalledTimes(1));
  expect(p.request).toHaveBeenCalledTimes(1);
  expect(p.request.mock.calls[0][0]).toBe(
    `/api/workspaces/:workspaceId/creative/creatives/${creative.id}/variants`,
  );
  expect(JSON.parse(String(p.request.mock.calls[0][1]?.body))).toEqual({
    creationId: expect.any(String),
    parentVariantId: p.variant.id,
    input: { ...p.variant.draftInput, prompt: "Edited prompt" },
    script: "Original separate script",
    language: "de",
  });
  expect(p.variant.draftInput.prompt).toBe("Original prompt");
});
it("previews only an exact validated source using the protected workspace route", async () => {
  const p = setup();
  render(<SavedVariantInputs {...p} />);
  fireEvent.click(
    screen.getAllByRole("button", { name: "Preview exact source" })[0],
  );
  const img = await screen.findByAltText(`Saved source ${second} version 4`);
  expect(p.request.mock.calls[0][0]).toBe(
    `/api/workspaces/:workspaceId/creative/media/${second}?version=4`,
  );
  expect(img.getAttribute("src")).toBe(
    `/api/workspaces/workspace-a/creative/media/${second}/preview?version=4`,
  );
  fireEvent.error(img);
  expect(screen.queryByAltText(`Saved source ${second} version 4`)).toBeNull();
  click("Retry exact source preview");
  await screen.findByAltText(`Saved source ${second} version 4`);
});
it.each(["changed", "wrong-id", "not-ready", "wrong-type", "wrong-mime"])(
  "refuses %s metadata instead of substituting a current source",
  async (reason) => {
    const p = setup();
    p.request.mockResolvedValue({
      media: {
        id: reason === "wrong-id" ? first : second,
        version: reason === "changed" ? 8 : 4,
        status: reason === "not-ready" ? "quarantined" : "ready",
        mediaType: reason === "wrong-type" ? "video" : "image",
        mimeType:
          reason === "wrong-mime"
            ? "application/octet-stream"
            : reason === "wrong-type"
              ? "video/mp4"
              : "image/png",
      },
    });
    render(<SavedVariantInputs {...p} />);
    fireEvent.click(
      screen.getAllByRole("button", { name: "Preview exact source" })[0],
    );
    await screen.findByText(
      /The exact saved source is unavailable or incompatible/,
    );
    expect(
      screen.queryByAltText(`Saved source ${second} version 4`),
    ).toBeNull();
  },
);
it("keeps unavailable source preview retry explicit without altering saved references", async () => {
  const p = setup();
  p.request.mockRejectedValueOnce(Error("Source was deleted"));
  render(<SavedVariantInputs {...p} />);
  fireEvent.click(
    screen.getAllByRole("button", { name: "Preview exact source" })[0],
  );
  await screen.findByText("Source was deleted");
  expect(p.request).toHaveBeenCalledTimes(1);
  click("Retry exact source preview");
  await screen.findByAltText(`Saved source ${second} version 4`);
});
it.each(["conflict", "uncertain"])(
  "blocks repeated writes after a %s response until explicit reconciliation",
  async (reason) => {
    const p = setup();
    p.request.mockRejectedValue(
      Object.assign(
        Error(
          reason === "conflict" ? "Selected media changed" : "Response lost",
        ),
        { status: reason === "conflict" ? 409 : 0 },
      ),
    );
    render(<SavedVariantInputs {...p} />);
    click("Resume selected variant inputs");
    click("Save as new variant");
    await screen.findByText(
      reason === "conflict" ? "Selected media changed" : "Response lost",
    );
    expect(
      screen.getByRole("button", { name: "Save as new variant" }),
    ).toHaveProperty("disabled", true);
    click("Save as new variant");
    expect(p.request).toHaveBeenCalledTimes(1);
    expect(p.onSaved).not.toHaveBeenCalled();
    expect(p.notify).not.toHaveBeenCalled();
    click("Reload saved variants");
    expect(p.onSaved).toHaveBeenCalledTimes(1);
  },
);
it.each([
  ["slideshow", "slideshow"],
  ["ai", "ai:video"],
  ["wall-of-text", "image"],
])(
  "recovers a legacy %s copy with no stored language and an unsupported workspace default",
  async (formatKey, modeKey) => {
    const p = setup();
    const saved = {
      ...p.variant,
      script: null,
      draftInput: { formatKey, modeKey, prompt: "Older prompt", options: {} },
    };
    p.request.mockRejectedValueOnce(
      new ApiError(
        "CONFLICT",
        "Choose a supported writing language for this draft.",
        409,
      ),
    );
    render(
      <SavedVariantInputs
        {...p}
        creative={{ ...creative, formatKey, modeKey }}
        variant={saved}
      />,
    );
    click("Resume selected variant inputs");
    const field = screen.getByLabelText("Revision language");
    expect(field).toHaveProperty("value", "workspace");
    fireEvent.change(screen.getByLabelText("Resumed prompt"), {
      target: { value: "Keep this edit" },
    });
    click("Save as new variant");
    await screen.findByText(
      "Choose a supported writing language for this draft.",
    );
    expect(
      screen.queryByRole("button", { name: "Reload saved variants" }),
    ).toBeNull();
    expect(
      screen.getByRole("button", { name: "Save as new variant" }),
    ).toHaveProperty("disabled", true);
    expect(p.request).toHaveBeenCalledTimes(1);
    fireEvent.change(field, { target: { value: "fr" } });
    expect(
      screen.queryByRole("option", { name: "Use workspace default" }),
    ).toBeNull();
    click("Save as new variant");
    await waitFor(() => expect(p.onSaved).toHaveBeenCalledTimes(1));
    const body = JSON.parse(String(p.request.mock.calls[1][1]?.body));
    expect(body).toEqual({
      creationId: expect.any(String),
      input: { ...saved.draftInput, prompt: "Keep this edit" },
      parentVariantId: saved.id,
      language: "fr",
    });
    expect(createVariantSchema.safeParse(body).success).toBe(true);
  },
);
it("allows incomplete source-free drafts without fabricating a reference or script", async () => {
  const saved = {
    ...variant(),
    script: null,
    draftInput: {
      formatKey: "slideshow",
      modeKey: "slideshow",
      prompt: "",
      options: {},
      media: [],
      sets: [],
    },
  };
  const p = setup(saved as never);
  render(<SavedVariantInputs {...p} />);
  expect(screen.getByText(/No source media saved/)).toBeTruthy();
  click("Resume selected variant inputs");
  click("Save as new variant");
  await waitFor(() => expect(p.onSaved).toHaveBeenCalled());
  expect(JSON.parse(String(p.request.mock.calls[0][1]?.body))).toEqual({
    creationId: expect.any(String),
    parentVariantId: saved.id,
    input: saved.draftInput,
  });
});
it("refuses unknown or inconsistent saved input shapes and aliases", () => {
  const original = variant();
  for (const input of [
    {},
    { ...original.draftInput, formatKey: "slideshow-alias" },
    { ...original.draftInput, modeKey: "video" },
    { ...original.draftInput, options: { durationSeconds: 30 } },
    { ...original.draftInput, extra: true },
    { ...original.draftInput, media: [{ assetId: second, version: 4 }] },
  ])
    expect(
      parseSavedVariantInput(creative, { ...original, draftInput: input }),
    ).toBeNull();
  expect(
    parseSavedVariantInput(
      { ...creative, formatKey: "custom", modeKey: "image" },
      original,
    ),
  ).toBeNull();
});
it("does not offer resume for archived variants or creatives", () => {
  const p = setup({ ...variant(), lifecycle: "archived" });
  render(<SavedVariantInputs {...p} />);
  expect(
    screen.queryByRole("button", { name: "Resume selected variant inputs" }),
  ).toBeNull();
  expect(p.request).not.toHaveBeenCalled();
});
it.each(["workspace", "actor", "generation", "session"])(
  "ignores old preview and save completions after %s changes",
  async (scope) => {
    const p = setup();
    let resolve!: (value: unknown) => void;
    p.request.mockImplementation(
      () =>
        new Promise((finish) => {
          resolve = finish;
        }),
    );
    const view = render(<SavedVariantInputs {...p} />);
    click("Resume selected variant inputs");
    click("Save as new variant");
    await waitFor(() => expect(p.request).toHaveBeenCalledTimes(1));
    if (scope === "session") h.auth = { ...h.auth, sessionId: "other" };
    else
      h.workspace = {
        ...h.workspace,
        ...(scope === "workspace"
          ? { id: "workspace-b" }
          : scope === "actor"
            ? { actorId: "other" }
            : { generation: 2 }),
      };
    view.rerender(<SavedVariantInputs {...p} />);
    await act(async () => resolve(childResult(p.request.mock.calls[0][1])));
    expect(p.onSaved).not.toHaveBeenCalled();
    expect(p.notify).not.toHaveBeenCalled();
  },
);
it("ignores a late preview after the selected variant changes", async () => {
  const p = setup();
  let resolve!: (value: unknown) => void;
  p.request.mockImplementation(
    () =>
      new Promise((finish) => {
        resolve = finish;
      }),
  );
  const view = render(<SavedVariantInputs {...p} />);
  fireEvent.click(
    screen.getAllByRole("button", { name: "Preview exact source" })[0],
  );
  view.rerender(
    <SavedVariantInputs
      {...p}
      variant={{ ...p.variant, id: "other-variant" }}
    />,
  );
  await act(async () =>
    resolve({
      media: {
        id: second,
        version: 4,
        status: "ready",
        mediaType: "image",
        mimeType: "image/png",
      },
    }),
  );
  expect(screen.queryByAltText(`Saved source ${second} version 4`)).toBeNull();
});

it("cancels text and option edits without changing the selected original or creating a variant", () => {
  const p = setup();
  render(<SavedVariantInputs {...p} />);
  click("Resume selected variant inputs");
  fireEvent.change(screen.getByLabelText("Resumed prompt"), {
    target: { value: "Abandoned edit" },
  });
  fireEvent.change(screen.getByLabelText("Saved option mentionBrand"), {
    target: { value: "true" },
  });
  click("Cancel resume");
  click("Resume selected variant inputs");
  expect(screen.getByLabelText("Resumed prompt")).toHaveProperty(
    "value",
    "Original prompt",
  );
  expect(screen.getByLabelText("Saved option mentionBrand")).toHaveProperty(
    "value",
    "false",
  );
  expect(p.request).not.toHaveBeenCalled();
});
it("admits one child save for synchronously doubled events", async () => {
  const p = setup();
  let finish!: (value: unknown) => void;
  p.request.mockImplementation(
    () =>
      new Promise((resolve) => {
        finish = resolve;
      }),
  );
  render(<SavedVariantInputs {...p} />);
  click("Resume selected variant inputs");
  const save = screen.getByRole("button", { name: "Save as new variant" });
  act(() => {
    fireEvent.click(save);
    fireEvent.click(save);
  });
  await waitFor(() => expect(p.request).toHaveBeenCalledTimes(1));
  await act(async () => finish(childResult(p.request.mock.calls[0][1])));
  expect(p.onSaved).toHaveBeenCalledTimes(1);
});
it("preserves an AI image mode and seed/aspect inputs without exposing provider submission", async () => {
  const p = setup();
  const ai = { ...creative, formatKey: "ai", modeKey: "ai:image" };
  const saved = {
    ...p.variant,
    script: null,
    draftInput: {
      formatKey: "ai",
      modeKey: "ai:image",
      prompt: "Saved still",
      options: { aspectRatio: "1:1", seed: 42 },
      media: [{ assetId: first, version: 2 }],
    },
  };
  render(<SavedVariantInputs {...p} creative={ai} variant={saved} />);
  click("Resume selected variant inputs");
  click("Save as new variant");
  await waitFor(() => expect(p.onSaved).toHaveBeenCalled());
  expect(JSON.parse(String(p.request.mock.calls[0][1]?.body))).toEqual({
    creationId: expect.any(String),
    parentVariantId: saved.id,
    input: saved.draftInput,
  });
  expect(
    p.request.mock.calls.every(
      ([path]) => !/quotes|jobs|capabilities/.test(path),
    ),
  ).toBe(true);
});
it("renders an authorized video source without changing the stored source version", async () => {
  const p = setup();
  const footage = { ...creative, formatKey: "speaking-hook", modeKey: "video" };
  const saved = {
    ...p.variant,
    draftInput: {
      formatKey: footage.formatKey,
      modeKey: footage.modeKey,
      prompt: "Hook",
      media: [{ assetId: first, version: 8 }],
    },
  };
  p.request.mockResolvedValue({
    media: {
      id: first,
      version: 8,
      status: "ready",
      mediaType: "video",
      mimeType: "video/mp4",
    },
  });
  render(<SavedVariantInputs {...p} creative={footage} variant={saved} />);
  click("Preview exact source");
  const preview = await screen.findByLabelText(
    `Saved source ${first} version 8`,
  );
  expect(preview.tagName).toBe("VIDEO");
  expect(preview.getAttribute("src")).toContain(
    `/media/${first}/preview?version=8`,
  );
});

it("rejects an emptied numeric option without silently turning it into a default seed", async () => {
  const p = setup();
  const ai = { ...creative, formatKey: "ai", modeKey: "ai:image" };
  const saved = {
    ...p.variant,
    script: null,
    draftInput: {
      formatKey: "ai",
      modeKey: "ai:image",
      prompt: "Still",
      options: { seed: 42 },
    },
  };
  render(<SavedVariantInputs {...p} creative={ai} variant={saved} />);
  click("Resume selected variant inputs");
  fireEvent.change(screen.getByLabelText("Saved option seed"), {
    target: { value: "" },
  });
  click("Save as new variant");
  expect(await screen.findByText(/Keep the saved format/)).toBeTruthy();
  expect(p.request).not.toHaveBeenCalled();
  fireEvent.change(screen.getByLabelText("Saved option seed"), {
    target: { value: "7" },
  });
  click("Save as new variant");
  await waitFor(() => expect(p.onSaved).toHaveBeenCalled());
  expect(
    JSON.parse(String(p.request.mock.calls[0][1]?.body)).input.options.seed,
  ).toBe(7);
});
it("refuses structured scripts that cannot be preserved by the existing plain-text child contract", () => {
  const saved = variant();
  expect(
    parseSavedVariantInput(creative, {
      ...saved,
      script: {
        ...saved.script,
        body: { text: "Text", scenes: ["unsupported"] },
      },
    }),
  ).toBeNull();
});

it("reviews a ready generic audio source through the protected preview without claiming an output", async () => {
  const p = setup();
  const generic = {
    ...creative,
    formatKey: "talking-head-ugc",
    modeKey: "video",
  };
  const saved = {
    ...p.variant,
    draftInput: {
      formatKey: generic.formatKey,
      modeKey: generic.modeKey,
      prompt: "Saved generic inputs",
      media: [{ assetId: first, version: 8 }],
    },
  };
  p.request.mockResolvedValue({
    media: {
      id: first,
      version: 8,
      status: "ready",
      mediaType: "audio",
      mimeType: "audio/wav",
    },
  });
  render(<SavedVariantInputs {...p} creative={generic} variant={saved} />);
  click("Preview exact source");
  const audio = await screen.findByLabelText(`Saved source ${first} version 8`);
  expect(audio.tagName).toBe("AUDIO");
  expect(audio.getAttribute("src")).toBe(
    `/api/workspaces/workspace-a/creative/media/${first}/preview?version=8`,
  );
  expect(p.request).toHaveBeenCalledTimes(1);
  expect(p.request.mock.calls[0][1]?.method).toBeUndefined();
});
it("rejects audio as a saved source for a format requiring image input", async () => {
  const p = setup();
  p.request.mockResolvedValue({
    media: {
      id: second,
      version: 4,
      status: "ready",
      mediaType: "audio",
      mimeType: "audio/wav",
    },
  });
  render(<SavedVariantInputs {...p} />);
  fireEvent.click(
    screen.getAllByRole("button", { name: "Preview exact source" })[0],
  );
  await screen.findByText(/exact saved source is unavailable or incompatible/);
  expect(
    screen.queryByLabelText(`Saved source ${second} version 4`),
  ).toBeNull();
});
it("assigns and privately retains a child creation identity before an uncertain POST", async () => {
  const p = setup();
  p.request.mockRejectedValue(Error("Response lost"));
  render(<SavedVariantInputs {...p} />);
  click("Resume selected variant inputs");
  fireEvent.change(screen.getByLabelText("Resumed prompt"), {
    target: { value: "Private unique edited prompt" },
  });
  click("Save as new variant");
  await screen.findByText("Response lost");
  const body = JSON.parse(String(p.request.mock.calls[0][1]?.body));
  expect(body.creationId).toMatch(/^[0-9a-f-]{36}$/);
  const storage = JSON.stringify({ ...sessionStorage });
  expect(storage).toContain(body.creationId);
  expect(storage).not.toContain("Private unique edited prompt");
  expect(storage).not.toContain("Original separate script");
});
it("deliberately retries the exact earlier child command after uncertainty", async () => {
  const p = setup();
  p.request.mockRejectedValue(Error("Response lost"));
  render(<SavedVariantInputs {...p} />);
  click("Resume selected variant inputs");
  click("Save as new variant");
  await screen.findByText("Response lost");
  click("Retry earlier save");
  await waitFor(() => expect(p.request).toHaveBeenCalledTimes(2));
  expect(p.request.mock.calls[1]).toEqual(p.request.mock.calls[0]);
});
it("retains an unresolved reload marker without a body or implicit new-key write", async () => {
  const p = setup();
  p.request.mockRejectedValue(Error("Response lost"));
  const view = render(<SavedVariantInputs {...p} />);
  click("Resume selected variant inputs");
  click("Save as new variant");
  await screen.findByText("Response lost");
  view.unmount();
  const q = setup();
  render(<SavedVariantInputs {...q} />);
  await screen.findByText(/Earlier child save/);
  expect(
    screen.queryByRole("button", { name: "Resume selected variant inputs" }),
  ).toBeNull();
  expect(q.request).not.toHaveBeenCalled();
});

it("reconstructs an uncertain reload with the same key only when every input matches", async () => {
  const p = setup();
  p.request.mockRejectedValue(Error("Response lost"));
  const view = render(<SavedVariantInputs {...p} />);
  click("Resume selected variant inputs");
  fireEvent.change(screen.getByLabelText("Resumed prompt"), {
    target: { value: "Earlier edited prompt" },
  });
  click("Save as new variant");
  await screen.findByText("Response lost");
  const original = p.request.mock.calls[0];
  view.unmount();
  const q = setup();
  render(<SavedVariantInputs {...q} />);
  await screen.findByText(/Earlier child save/);
  click("Reconstruct earlier save");
  fireEvent.change(screen.getByLabelText("Resumed prompt"), {
    target: { value: "Different prompt" },
  });
  click("Retry reconstructed save");
  await screen.findByText(/These inputs differ from the earlier save/);
  expect(q.request).not.toHaveBeenCalled();
  fireEvent.change(screen.getByLabelText("Resumed prompt"), {
    target: { value: "Earlier edited prompt" },
  });
  click("Retry reconstructed save");
  await waitFor(() => expect(q.onSaved).toHaveBeenCalledTimes(1));
  expect(q.request.mock.calls[0]).toEqual(original);
});
it.each(["missing", "wrong-hash", "wrong-parent"])(
  "holds an acknowledgement with %s proof as uncertain",
  async (kind) => {
    const p = setup();
    p.request.mockImplementation(async (_path, init) => {
      const result = childResult(init);
      if (kind === "missing")
        return { variant: { ...result.variant, creationReceipt: undefined } };
      if (kind === "wrong-parent")
        return { variant: { ...result.variant, parentVariantId: first } };
      return {
        variant: {
          ...result.variant,
          creationReceipt: {
            ...result.variant.creationReceipt,
            requestHash: "0".repeat(64),
          },
        },
      };
    });
    render(<SavedVariantInputs {...p} />);
    click("Resume selected variant inputs");
    click("Save as new variant");
    await screen.findByText(/saved child variant did not match/i);
    expect(p.onSaved).not.toHaveBeenCalled();
    expect(
      screen.getByRole("button", { name: "Retry earlier save" }),
    ).toBeTruthy();
  },
);
it("discloses unavailable reload storage while retaining the exact mounted retry", async () => {
  const store = vi
    .spyOn(Storage.prototype, "setItem")
    .mockImplementation(() => {
      throw Error("Storage unavailable");
    });
  try {
    const p = setup();
    p.request.mockRejectedValue(Error("Response lost"));
    render(<SavedVariantInputs {...p} />);
    click("Resume selected variant inputs");
    click("Save as new variant");
    await screen.findByText("Response lost");
    await screen.findByText(/Reload recovery is unavailable/);
    click("Retry earlier save");
    await waitFor(() => expect(p.request).toHaveBeenCalledTimes(2));
    expect(p.request.mock.calls[1]).toEqual(p.request.mock.calls[0]);
  } finally {
    store.mockRestore();
  }
});

it("blocks a new child when an earlier recovery marker is malformed", async () => {
  const p = setup();
  const key = `creative.saved-child.v1:${JSON.stringify([h.workspace.id, h.workspace.actorId, creative.id, variant().id])}`;
  sessionStorage.setItem(key, '{"creationId":"broken"}');
  render(<SavedVariantInputs {...p} />);
  await screen.findByText(/Earlier save recovery data is invalid/);
  expect(
    screen.queryByRole("button", { name: "Resume selected variant inputs" }),
  ).toBeNull();
  expect(p.request).not.toHaveBeenCalled();
  expect(sessionStorage.getItem(key)).toBe('{"creationId":"broken"}');
});

it("rejects a stale outcome ticket inside the session after another send", async () => {
  const p = setup();
  p.request.mockRejectedValue(Error("Reply lost"));
  const session = new SavedVariantSession({
    workspaceId: h.workspace.id,
    actorId: h.workspace.actorId,
  });
  render(<SavedVariantInputs {...p} session={session} />);
  click("Resume selected variant inputs");
  click("Save as new variant");
  await screen.findByText("Reply lost");
  const key = JSON.stringify([creative.id, p.variant.id]);
  act(() =>
    session.readCompleted(creative.id, session.readStarted(), [p.variant]),
  );
  const write = session.writes.get(key);
  if (!write?.readback) throw Error("Missing reviewed write");
  const oldRead = write.readback;
  p.request.mockRejectedValueOnce(Error("Retry lost"));
  click("Retry earlier save");
  await screen.findByText("Retry lost");
  expect(write.readback).toBeUndefined();
  expect(write.readAfter).toBeGreaterThanOrEqual(oldRead.ticket);
  write.readback = oldRead;
  expect(session.canReviewOutcome(key, write)).toBe(false);
  expect(session.reviewOutcome(key, write)).toBe(false);
  expect(session.writes.get(key)).toBe(write);
});
it.each(["access", "retired"] as const)(
  "does not clear a reviewed marker after %s scope invalidation",
  async (mode) => {
    const p = setup();
    const session = new SavedVariantSession({
      workspaceId: h.workspace.id,
      actorId: h.workspace.actorId,
    });
    const key = `creative.saved-child.v1:${JSON.stringify([h.workspace.id, h.workspace.actorId, creative.id, p.variant.id])}`;
    const raw = '{"creationId":"invalid"}';
    sessionStorage.setItem(key, raw);
    render(<SavedVariantInputs {...p} session={session} />);
    await screen.findByText(/Earlier save recovery data is invalid/);
    act(() =>
      session.readCompleted(creative.id, session.readStarted(), [p.variant]),
    );
    fireEvent.click(
      await screen.findByRole("checkbox", {
        name: /reviewed the saved variants/i,
      }),
    );
    if (mode === "access") h.fresh = false;
    else session.retire();
    click("Start a new parent copy after review");
    expect(sessionStorage.getItem(key)).toBe(raw);
    expect(p.request).not.toHaveBeenCalled();
  },
);
