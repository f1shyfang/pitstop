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
import { hashCreativeInput } from "../application/creative-service";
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
import { StudioBuilder } from "./studio-builder";

const h = vi.hoisted(() => ({
  request: vi.fn(),
  upload: vi.fn(),
  supported: true,
  fresh: true,
  generation: 1,
  recoveryEpoch: 0,
  recoveryAllowed: true as boolean | undefined,
  rejectHold: false,
  sessionId: "slide-session",
  actorId: "slide-actor",
  workspaceId: "ae000000-0000-4000-8000-000000000001",
}));
vi.mock("@clerk/nextjs", () => ({
  useAuth: () => ({ isLoaded: true, isSignedIn: true, sessionId: h.sessionId }),
}));
vi.mock("next/navigation", () => ({
  useSearchParams: () => new URLSearchParams(),
}));
vi.mock("next/image", () => ({
  default: ({
    unoptimized: _,
    ...props
  }: ComponentProps<"img"> & { unoptimized?: boolean }) => {
    // biome-ignore lint/performance/noImgElement: controlled Next Image preview events.
    return <img {...props} alt={props.alt ?? ""} />;
  },
}));
vi.mock("@/modules/creative/client/workspace-client", () => ({
  useWorkspace: () => ({
    status: "ready",
    id: h.workspaceId,
    actorId: h.actorId,
    generation: h.generation,
  }),
  workspaceScopeKey: () =>
    JSON.stringify([h.workspaceId, h.actorId, h.generation]),
  useWorkspaceApi: () => api,
  uploadCreativeMedia: h.upload,
}));
vi.mock("./reviewed-brand-recovery", async (importOriginal) => ({
  ...(await importOriginal<typeof import("./reviewed-brand-recovery")>()),
  useBrandRecoveryScope: (journey: string) => {
    const owner = {
      actorId: h.actorId,
      workspaceId: h.workspaceId,
      sessionId: h.sessionId,
      epoch: h.recoveryEpoch,
    };
    return {
      key: JSON.stringify(owner),
      journey,
      // Explicit controlled authority for admission in standalone component
      // controls; real identity and refresh use the mounted provider suite.
      authorized: () =>
        h.recoveryAllowed === true &&
        h.fresh &&
        h.actorId === owner.actorId &&
        h.workspaceId === owner.workspaceId &&
        h.sessionId === owner.sessionId &&
        h.recoveryEpoch === owner.epoch,
    };
  },
}));
vi.mock("./slide-refresh-recovery", async (importOriginal) => {
  const original =
    await importOriginal<typeof import("./slide-refresh-recovery")>();
  return {
    ...original,
    useSlideRecovery<T>(journey: string) {
      const recovery = original.useSlideRecovery<T>(journey);
      return {
        ...recovery,
        hold: (...args: Parameters<typeof recovery.hold>) =>
          h.rejectHold
            ? {
                admitted: false,
                parentKnown: vi.fn(),
                variantSent: vi.fn(),
                finish: vi.fn(),
                abort: vi.fn(),
                recordMarker: vi.fn(),
              }
            : recovery.hold(...args),
      };
    },
  };
});
vi.mock("@/components/fastlane/app", () => ({
  UploadArea: ({ onFiles }: { onFiles: (files: File[]) => void }) => (
    <input
      type="file"
      multiple
      aria-label="Controlled upload"
      onChange={(event) => onFiles(Array.from(event.target.files ?? []))}
    />
  ),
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
  `ae000000-0000-4000-8000-${String(n).padStart(12, "0")}`;
const a = { assetId: id(2), version: 2 },
  b = { assetId: id(3), version: 4 },
  c = { assetId: id(4), version: 6 };
const sourceSet = { setId: id(5), version: 3, members: [a, b] };
const creative = {
  id: id(6),
  title: "Slideshow draft",
  formatKey: "slideshow",
  modeKey: "slideshow",
};
const api = { request: h.request, isCurrent: () => h.fresh };
const capability = () => ({
  formatKey: "slideshow",
  modeKey: "slideshow",
  available: false,
  models: [],
  options: [],
  ...(h.supported
    ? {
        draftInput: {
          slideComposition: { version: 1, maxSlides: 50, maxTextLength: 5000 },
        },
      }
    : {}),
});
const saved = () => ({
  id: id(7),
  creativeId: creative.id,
  lifecycle: "draft",
  draftInput: {
    formatKey: "slideshow",
    modeKey: "slideshow",
    prompt: "Global notes",
    media: [],
    sets: [sourceSet],
    slideComposition: {
      version: 1,
      slides: [
        { media: b, text: "Second first\r\n  exact" },
        { media: a, text: "First last" },
      ],
    },
  },
  script: null,
});
beforeEach(() => {
  sessionStorage.clear();
  h.recoveryEpoch++;
  h.recoveryAllowed = true;
  h.rejectHold = false;
  h.supported = true;
  h.fresh = true;
  h.generation = 1;
  h.sessionId = "slide-session";
  h.actorId = "slide-actor";
  h.workspaceId = id(1);
  h.upload.mockReset();
  h.upload.mockImplementation(async (_api, file) => ({
    id: id(100 + Number(file.name.split(".")[0])),
    version: 1,
    status: "ready",
    mediaType: "image",
    context: "slideshow_member",
    mimeType: "image/png",
    bytes: 3,
  }));
  h.request.mockReset();
  h.request.mockImplementation(async (path: string, init?: RequestInit) => {
    if (path.endsWith("/capabilities")) return { capabilities: [capability()] };
    if (path.includes("/media?"))
      return {
        media: [a, b, c].map((ref) => ({
          id: ref.assetId,
          version: ref.version,
          status: "ready",
          mediaType: "image",
          context: "slideshow_member",
          mimeType: "image/png",
          bytes: 3,
        })),
        nextCursor: null,
      };
    if (path.includes("/sets?"))
      return {
        sets: [
          {
            id: sourceSet.setId,
            name: "Saved sequence",
            version: 3,
            mediaType: "image",
            members: sourceSet.members.map((ref, position) => ({
              mediaId: ref.assetId,
              mediaVersion: ref.version,
              position,
            })),
          },
        ],
        nextCursor: null,
      };
    if (path.endsWith("/preferences"))
      return { workspace: { language: "English", version: 1 } };
    if (path.endsWith("/creatives"))
      return { creative: { ...creative, version: 1 } };
    if (path.endsWith(`/creatives/${creative.id}`))
      return { creative: { ...creative, version: 1 } };
    if (path.endsWith("/variants") && init?.method !== "POST") {
      const { draftInput, ...variant } = saved();
      return {
        variants: [
          { ...variant, input: draftInput },
          { ...variant, id: id(9), input: draftInput },
        ],
      };
    }
    if (path.endsWith("/variants") && init?.method === "POST") {
      const command = createVariantSchema.parse(JSON.parse(String(init.body)));
      const writingLanguage = command.languagePreference
        ? {
            source: "workspace",
            language: command.languagePreference.language,
            version: command.languagePreference.version,
          }
        : command.language
          ? { source: "override", language: command.language, version: null }
          : undefined;
      return {
        variant: {
          id: command.creationId ?? id(8),
          inputHash: hashCreativeInput({
            creativeId: creative.id,
            parentVariantId: command.parentVariantId ?? null,
            draftInput: command.input,
            script: command.script ?? null,
            language: writingLanguage?.language ?? "en",
            ...(writingLanguage ? { writingLanguage } : {}),
          }),
          ...(writingLanguage ? { writingLanguage } : {}),
          ...command,
          creativeId: creative.id,
          ...(command.creationId
            ? {
                creationReceipt: {
                  creationId: command.creationId,
                  requestHash: createHash("sha256")
                    .update(
                      canonicalCreationJson(
                        variantCreationIntent(
                          { workspaceId: h.workspaceId, actorId: h.actorId },
                          creative.id,
                          command,
                        ),
                      ),
                    )
                    .digest("hex"),
                },
              }
            : {}),
        },
      };
    }
    if (path.includes("/media/")) {
      const ref = [a, b, c].find((ref) => path.includes(ref.assetId));
      if (ref)
        return {
          media: {
            id: ref.assetId,
            version: ref.version,
            status: "ready",
            mediaType: "image",
            context: "slideshow_member",
            mimeType: "image/png",
            bytes: 3,
          },
        };
    }
    throw Error(`Unexpected controlled request ${path}`);
  });
});
afterEach(cleanup);
const click = (name: string | RegExp) =>
  fireEvent.click(screen.getByRole("button", { name }));
const writes = () =>
  h.request.mock.calls.filter(
    ([path, init]) => path.endsWith("/variants") && init?.method === "POST",
  );
async function builder() {
  render(<StudioBuilder slug="slideshow" notify={vi.fn()} onSaved={vi.fn()} />);
  await screen.findByRole("checkbox", { name: /Saved sequence/ });
  await waitFor(() =>
    expect(screen.getByRole("button", { name: "Save draft" })).toHaveProperty(
      "disabled",
      false,
    ),
  );
}
it("authors exact slide text and reorder from a selected set and saves only a private draft", async () => {
  await builder();
  fireEvent.click(screen.getByRole("checkbox", { name: /Saved sequence/ }));
  click("Initialize slide sequence");
  fireEvent.change(screen.getByLabelText("Slide 1 text"), {
    target: { value: "  Card A\n\t exact  " },
  });
  fireEvent.change(screen.getByLabelText("Slide 2 text"), {
    target: { value: "Card B" },
  });
  click("Move slide 2 up");
  expect(screen.getByLabelText("Slide 1 text")).toHaveProperty(
    "value",
    "Card B",
  );
  click("Save draft");
  await waitFor(() => expect(writes()).toHaveLength(1));
  const input = JSON.parse(writes()[0][1].body).input;
  expect(input.slideComposition).toEqual({
    version: 1,
    slides: [
      { media: b, text: "Card B" },
      { media: a, text: "  Card A\n\t exact  " },
    ],
  });
  expect(input.sets).toEqual([sourceSet]);
  expect(
    h.request.mock.calls.some(
      ([path]) => path.endsWith("/quotes") || path.endsWith("/jobs"),
    ),
  ).toBe(false);
});
it("reads exact immutable saved sequence and explicitly resumes into a keyed child", async () => {
  const original = saved();
  expect(parseSavedVariantInput(creative, original)).not.toBeNull();
  render(
    <SavedVariantInputs
      api={api}
      creative={creative}
      variant={original}
      notify={vi.fn()}
      onSaved={vi.fn()}
      session={
        new SavedVariantSession({
          workspaceId: h.workspaceId,
          actorId: h.actorId,
        })
      }
    />,
  );
  const sequence = await screen.findByRole("list", {
    name: "Saved slide sequence",
  });
  expect(within(sequence).getByText(/Second first/)).toBeTruthy();
  click("Resume selected variant inputs");
  await screen.findByLabelText("Slide 1 text");
  fireEvent.change(screen.getByLabelText("Slide 1 text"), {
    target: { value: "Explicit child card" },
  });
  click("Move slide 2 up");
  click("Save as new variant");
  await waitFor(() => expect(writes()).toHaveLength(1));
  const command = JSON.parse(writes()[0][1].body);
  expect(command.parentVariantId).toBe(original.id);
  expect(command.creationId).toMatch(/^[a-f0-9-]{36}$/);
  expect(command.input.slideComposition.slides).toEqual([
    { media: a, text: "First last" },
    { media: b, text: "Explicit child card" },
  ]);
  expect(original.draftInput.slideComposition.slides[0].text).toBe(
    "Second first\r\n  exact",
  );
});
it("keeps unsupported discovery closed and legacy bodies free of implicit slide content", async () => {
  h.supported = false;
  await builder();
  expect(screen.getByText(/Slide authoring unavailable/)).toBeTruthy();
  expect(
    screen.queryByRole("button", { name: "Initialize slide sequence" }),
  ).toBeNull();
  fireEvent.change(screen.getByLabelText("Script or prompt"), {
    target: { value: "Legacy global script" },
  });
  click("Save draft");
  await waitFor(() => expect(writes()).toHaveLength(1));
  expect(JSON.parse(writes()[0][1].body).input).not.toHaveProperty(
    "slideComposition",
  );
});
it("appends a selected image without changing existing card order or text and confirms source-set detachment", async () => {
  await builder();
  fireEvent.click(screen.getByRole("checkbox", { name: /Saved sequence/ }));
  click("Initialize slide sequence");
  fireEvent.change(screen.getByLabelText("Slide 1 text"), {
    target: { value: "Keep A" },
  });
  click("Move slide 2 up");
  fireEvent.click(
    screen.getByRole("checkbox", {
      name: `Select media ${c.assetId} version 6`,
    }),
  );
  expect(screen.getByLabelText("Slide 2 text")).toHaveProperty(
    "value",
    "Keep A",
  );
  expect(screen.getByLabelText("Slide 3 text")).toHaveProperty("value", "");
  fireEvent.click(screen.getByRole("checkbox", { name: /Saved sequence/ }));
  expect(
    screen.getByRole("checkbox", { name: /Saved sequence/ }),
  ).toHaveProperty("checked", true);
  click("Remove slide 1");
  expect(
    screen.getByText(/detach the remaining exact set members/),
  ).toBeTruthy();
  click("Keep slide");
  expect(screen.getByLabelText("Slide 2 text")).toHaveProperty(
    "value",
    "Keep A",
  );
  click("Remove slide 1");
  click("Remove slide and detach set");
  expect(screen.getByLabelText("Slide 1 text")).toHaveProperty(
    "value",
    "Keep A",
  );
  click("Save draft");
  await waitFor(() => expect(writes()).toHaveLength(1));
  const input = JSON.parse(writes()[0][1].body).input;
  expect(input.sets).toEqual([]);
  expect(input.media).toEqual([c, a]);
  expect(
    input.slideComposition.slides.map(
      (slide: { media: unknown }) => slide.media,
    ),
  ).toEqual([a, c]);
});
it("clears only after confirmation and saves an explicit blank composition without losing global notes", async () => {
  await builder();
  fireEvent.click(screen.getByRole("checkbox", { name: /Saved sequence/ }));
  click("Initialize slide sequence");
  fireEvent.change(screen.getByLabelText("Script or prompt"), {
    target: { value: "Global notes remain" },
  });
  fireEvent.change(screen.getByLabelText("Slide 1 text"), {
    target: { value: "Unsaved card" },
  });
  click("Clear slide sequence and sources");
  click("Keep slide draft");
  expect(screen.getByLabelText("Slide 1 text")).toHaveProperty(
    "value",
    "Unsaved card",
  );
  click("Clear slide sequence and sources");
  click("Confirm clear slide draft");
  click("Save draft");
  await waitFor(() => expect(writes()).toHaveLength(1));
  expect(JSON.parse(writes()[0][1].body)).toMatchObject({
    input: {
      prompt: "Global notes remain",
      media: [],
      sets: [],
      slideComposition: { version: 1, slides: [] },
    },
    script: "Global notes remain",
  });
});
it("never truncates a 100-member legacy source set into the 50-slide protocol", async () => {
  const transport = h.request.getMockImplementation();
  if (!transport) throw Error("Missing transport");
  const members = Array.from({ length: 100 }, (_, i) => ({
    assetId: id(100 + i),
    version: 1,
  }));
  h.request.mockImplementation((path, init) =>
    path.includes("/sets?")
      ? Promise.resolve({
          sets: [
            {
              id: sourceSet.setId,
              name: "Large sequence",
              version: 3,
              mediaType: "image",
              members: members.map((ref, position) => ({
                mediaId: ref.assetId,
                mediaVersion: 1,
                position,
              })),
            },
          ],
        })
      : transport(path, init),
  );
  render(<StudioBuilder slug="slideshow" notify={vi.fn()} onSaved={vi.fn()} />);
  fireEvent.click(
    await screen.findByRole("checkbox", { name: /Large sequence/ }),
  );
  expect(
    screen.getByRole("button", { name: "Initialize slide sequence" }),
  ).toHaveProperty("disabled", true);
  expect(screen.getByText(/nothing will be truncated/)).toBeTruthy();
  click("Save draft");
  await waitFor(() => expect(writes()).toHaveLength(1));
  const input = JSON.parse(writes()[0][1].body).input;
  expect(input.sets[0].members).toHaveLength(100);
  expect(input).not.toHaveProperty("slideComposition");
});
it("preserves text through discovery loss and requires an explicit retry before saving a resumed composition", async () => {
  h.supported = false;
  const original = saved();
  render(
    <SavedVariantInputs
      api={api}
      creative={creative}
      variant={original}
      notify={vi.fn()}
      onSaved={vi.fn()}
    />,
  );
  expect(
    (await screen.findByRole("list", { name: "Saved slide sequence" }))
      .textContent,
  ).toContain("Second first");
  click("Resume selected variant inputs");
  await screen.findByText(/Slide authoring unavailable/);
  expect(
    screen.getByRole("button", { name: "Save as new variant" }),
  ).toHaveProperty("disabled", true);
  expect(writes()).toHaveLength(0);
  h.supported = true;
  click("Check slide authoring support");
  await screen.findByLabelText("Slide 1 text");
  expect(screen.getByLabelText("Slide 1 text")).toHaveProperty(
    "value",
    "Second first\n  exact",
  );
});
it("keeps the exact pinned version and text after a current-list reload shows a revised set", async () => {
  const transport = h.request.getMockImplementation();
  if (!transport) throw Error("Missing transport");
  let revised = false;
  h.request.mockImplementation((path, init) => {
    if (path.endsWith("/variants") && init?.method === "POST")
      return Promise.reject(
        new ApiError("CONFLICT", "Selected source changed.", 409),
      );
    if (path.includes("/sets?") && revised)
      return Promise.resolve({
        sets: [
          {
            id: sourceSet.setId,
            name: "Saved sequence",
            version: 4,
            mediaType: "image",
            members: [{ mediaId: a.assetId, mediaVersion: 3, position: 0 }],
          },
        ],
      });
    return transport(path, init);
  });
  await builder();
  fireEvent.click(screen.getByRole("checkbox", { name: /Saved sequence/ }));
  click("Initialize slide sequence");
  fireEvent.change(screen.getByLabelText("Slide 1 text"), {
    target: { value: "Pinned A text" },
  });
  click("Save draft");
  await waitFor(() => expect(writes()).toHaveLength(1));
  revised = true;
  click("Reload media choices");
  await screen.findByRole("checkbox", { name: /Saved sequence · version 4/ });
  expect(
    screen.getByRole("checkbox", { name: /Saved sequence · version 4/ }),
  ).toHaveProperty("checked", false);
  expect(screen.getByLabelText("Slide 1 text")).toHaveProperty(
    "value",
    "Pinned A text",
  );
  expect(
    screen.getByRole("list", { name: "Editable slide sequence" }).textContent,
  ).toContain("version 3");
  expect(writes()).toHaveLength(1);
});
it("guards unsaved slide navigation and leaves card text intact on cancellation", async () => {
  await builder();
  click("Initialize slide sequence");
  click("‹ Studio");
  expect(screen.getByText(/Leave this unsaved slide draft/)).toBeTruthy();
  expect(
    screen
      .getByRole("link", { name: "Leave without saving slides" })
      .getAttribute("href"),
  ).toBe("/studio/create");
  click("Keep editing slides");
  expect(screen.getByText(/Blank slide draft/)).toBeTruthy();
  expect(writes()).toHaveLength(0);
});

it("previews a saved exact version lazily and keeps text when source read fails", async () => {
  const transport = h.request.getMockImplementation();
  if (!transport) throw Error("Missing transport");
  h.request.mockImplementation((path, init) =>
    path.includes(`/media/${b.assetId}?`)
      ? Promise.reject(
          new ApiError("CONFLICT", "Exact source unavailable.", 409),
        )
      : transport(path, init),
  );
  render(
    <SavedVariantInputs
      api={api}
      creative={creative}
      variant={saved()}
      notify={vi.fn()}
      onSaved={vi.fn()}
    />,
  );
  expect(h.request).not.toHaveBeenCalled();
  fireEvent.click(
    screen.getAllByRole("button", { name: "Preview exact source" })[0],
  );
  await screen.findByText("Exact source unavailable.");
  expect(
    screen.getByRole("list", { name: "Saved slide sequence" }).textContent,
  ).toContain("Second first");
  expect(screen.queryByRole("img")).toBeNull();
  expect(writes()).toHaveLength(0);
});
it("rejects invalid card text before a write and retains it for correction", async () => {
  await builder();
  fireEvent.click(screen.getByRole("checkbox", { name: /Saved sequence/ }));
  click("Initialize slide sequence");
  fireEvent.change(screen.getByLabelText("Slide 1 text"), {
    target: { value: "Bad\u0000text" },
  });
  expect(screen.getByRole("button", { name: "Save draft" })).toHaveProperty(
    "disabled",
    true,
  );
  expect(screen.getByLabelText("Slide 1 text")).toHaveProperty(
    "value",
    "Bad\u0000text",
  );
  expect(writes()).toHaveLength(0);
  fireEvent.change(screen.getByLabelText("Slide 1 text"), {
    target: { value: "Corrected card" },
  });
  click("Save draft");
  await waitFor(() => expect(writes()).toHaveLength(1));
});
it("keeps raw saved CRLF and exact versions in an unedited resumed copy", async () => {
  const original = saved();
  render(
    <SavedVariantInputs
      api={api}
      creative={creative}
      variant={original}
      notify={vi.fn()}
      onSaved={vi.fn()}
    />,
  );
  click("Resume selected variant inputs");
  await screen.findByLabelText("Slide 1 text");
  click("Save as new variant");
  await waitFor(() => expect(writes()).toHaveLength(1));
  expect(JSON.parse(writes()[0][1].body).input.slideComposition).toEqual(
    original.draftInput.slideComposition,
  );
});
it("restores unsaved sequence edits when switching selected variants in the same scoped session", async () => {
  const session = new SavedVariantSession({
    workspaceId: h.workspaceId,
    actorId: h.actorId,
  });
  const original = saved();
  const other = { ...original, id: id(9) };
  const view = render(
    <SavedVariantInputs
      api={api}
      creative={creative}
      variant={original}
      notify={vi.fn()}
      onSaved={vi.fn()}
      session={session}
    />,
  );
  click("Resume selected variant inputs");
  await screen.findByLabelText("Slide 1 text");
  fireEvent.change(screen.getByLabelText("Slide 1 text"), {
    target: { value: "Local retained card" },
  });
  click("Move slide 2 up");
  view.rerender(
    <SavedVariantInputs
      api={api}
      creative={creative}
      variant={other}
      notify={vi.fn()}
      onSaved={vi.fn()}
      session={session}
    />,
  );
  view.rerender(
    <SavedVariantInputs
      api={api}
      creative={creative}
      variant={original}
      notify={vi.fn()}
      onSaved={vi.fn()}
      session={session}
    />,
  );
  await screen.findByLabelText("Slide 2 text");
  expect(screen.getByLabelText("Slide 2 text")).toHaveProperty(
    "value",
    "Local retained card",
  );
  expect(writes()).toHaveLength(0);
});
it("preserves the exact submitted slide body and child identity through a lost save reply", async () => {
  const transport = h.request.getMockImplementation();
  if (!transport) throw Error("Missing transport");
  let attempts = 0;
  h.request.mockImplementation((path, init) =>
    path.endsWith("/variants") && init?.method === "POST" && ++attempts === 1
      ? Promise.reject(Error("Lost reply"))
      : transport(path, init),
  );
  render(
    <SavedVariantInputs
      api={api}
      creative={creative}
      variant={saved()}
      notify={vi.fn()}
      onSaved={vi.fn()}
    />,
  );
  click("Resume selected variant inputs");
  await screen.findByLabelText("Slide 1 text");
  fireEvent.change(screen.getByLabelText("Slide 1 text"), {
    target: { value: "Pinned new text" },
  });
  click("Save as new variant");
  const retry = await screen.findByRole("button", {
    name: "Retry earlier save",
  });
  fireEvent.click(retry);
  await waitFor(() => expect(writes()).toHaveLength(2));
  expect(writes()[1][1].body).toBe(writes()[0][1].body);
});
it("pages and retries current image choices explicitly while preserving existing resumed cards", async () => {
  const transport = h.request.getMockImplementation();
  if (!transport) throw Error("Missing transport");
  let pages = 0;
  h.request.mockImplementation((path, init) => {
    if (path.includes("/media?")) {
      const cursor = new URL(path, "https://test.invalid").searchParams.get(
        "cursor",
      );
      if (!cursor)
        return Promise.resolve({ media: [], nextCursor: "page-two" });
      if (++pages === 1) return Promise.reject(Error("Page unavailable"));
      return Promise.resolve({
        media: [
          {
            id: c.assetId,
            version: 6,
            status: "ready",
            mediaType: "image",
            mimeType: "image/png",
          },
        ],
        nextCursor: null,
      });
    }
    return transport(path, init);
  });
  render(
    <SavedVariantInputs
      api={api}
      creative={creative}
      variant={saved()}
      notify={vi.fn()}
      onSaved={vi.fn()}
    />,
  );
  click("Resume selected variant inputs");
  await screen.findByLabelText("Slide 1 text");
  click("Choose another workspace image");
  await screen.findByRole("button", { name: "Load more images" });
  click("Load more images");
  await screen.findByRole("button", { name: "Retry image page" });
  click("Retry image page");
  await screen.findByRole("button", {
    name: `Add image ${c.assetId} version 6`,
  });
  click(`Add image ${c.assetId} version 6`);
  expect(screen.getByLabelText("Slide 1 text")).toHaveProperty(
    "value",
    "Second first\n  exact",
  );
  expect(screen.getByLabelText("Slide 3 text")).toHaveProperty("value", "");
  click("Save as new variant");
  await waitFor(() => expect(writes()).toHaveLength(1));
  expect(JSON.parse(writes()[0][1].body).input.media).toEqual([c]);
});
it("retries the failed first image page and never reopens closed choices from a late response", async () => {
  const transport = h.request.getMockImplementation();
  if (!transport) throw Error("Missing transport");
  let read = 0;
  let finish!: (value: unknown) => void;
  h.request.mockImplementation((path, init) =>
    path.includes("/media?")
      ? ++read === 1
        ? Promise.reject(Error("First page failed"))
        : new Promise((resolve) => {
            finish = resolve;
          })
      : transport(path, init),
  );
  render(
    <SavedVariantInputs
      api={api}
      creative={creative}
      variant={saved()}
      notify={vi.fn()}
      onSaved={vi.fn()}
    />,
  );
  click("Resume selected variant inputs");
  await screen.findByLabelText("Slide 1 text");
  click("Choose another workspace image");
  await screen.findByRole("button", { name: "Retry image page" });
  click("Retry image page");
  click("Close image choices");
  await act(async () => finish({ media: [], nextCursor: null }));
  expect(
    screen.queryByRole("region", { name: "Current workspace images" }),
  ).toBeNull();
  const reads = h.request.mock.calls.filter(([path]) =>
    path.includes("/media?"),
  );
  expect(reads).toHaveLength(2);
  expect(reads[1][0]).not.toContain("cursor=");
  expect(screen.getByLabelText("Slide 1 text")).toHaveProperty(
    "value",
    "Second first\n  exact",
  );
});
it("keeps oversized recognized saved input readable but refuses its full encoded Save command", async () => {
  const original = saved();
  const members = Array.from({ length: 16 }, (_, i) => ({
    assetId: id(100 + i),
    version: 2,
  }));
  const large = {
    ...original,
    draftInput: {
      ...original.draftInput,
      sets: [{ ...sourceSet, members }],
      slideComposition: {
        version: 1,
        slides: members.map((media) => ({ media, text: "界".repeat(5000) })),
      },
    },
  };
  render(
    <SavedVariantInputs
      api={api}
      creative={creative}
      variant={large}
      notify={vi.fn()}
      onSaved={vi.fn()}
    />,
  );
  expect(
    (await screen.findByRole("list", { name: "Saved slide sequence" }))
      .children,
  ).toHaveLength(16);
  click("Resume selected variant inputs");
  await screen.findByLabelText("Slide 16 text");
  expect(
    screen.getByRole("button", { name: "Save as new variant" }),
  ).toHaveProperty("disabled", true);
  expect(screen.getByText(/exceeds 224000 UTF-8 bytes/)).toBeTruthy();
  expect(writes()).toHaveLength(0);
});
it("ignores an old capability read across an actor and workspace replacement", async () => {
  const original = saved();
  let finish!: (value: unknown) => void;
  const transport = h.request.getMockImplementation();
  if (!transport) throw Error("Missing transport");
  h.request.mockImplementation((path, init) =>
    path.endsWith("/capabilities")
      ? new Promise((resolve) => {
          finish = resolve;
        })
      : transport(path, init),
  );
  const view = render(
    <SavedVariantInputs
      api={api}
      creative={creative}
      variant={original}
      notify={vi.fn()}
      onSaved={vi.fn()}
    />,
  );
  click("Resume selected variant inputs");
  await waitFor(() => expect(finish).toBeDefined());
  h.fresh = false;
  h.actorId = "other-actor";
  h.workspaceId = id(88);
  h.generation++;
  view.rerender(
    <SavedVariantInputs
      api={api}
      creative={creative}
      variant={original}
      notify={vi.fn()}
      onSaved={vi.fn()}
    />,
  );
  await act(async () => finish({ capabilities: [capability()] }));
  expect(screen.queryByLabelText("Slide 1 text")).toBeNull();
  expect(writes()).toHaveLength(0);
});
it("counts the exact UTF-8 child command including identity, language and script at the 224000-byte boundary", async () => {
  const original = saved();
  const members = Array.from({ length: 50 }, (_, i) => ({
    assetId: id(200 + i),
    version: 2,
  }));
  const input = {
    ...original.draftInput,
    sets: [{ ...sourceSet, members }],
    slideComposition: {
      version: 1,
      slides: members.map((media) => ({ media, text: "" })),
    },
  };
  const template = {
    creationId: id(999),
    parentVariantId: original.id,
    input,
    script: "Separate script",
    language: "de",
  };
  const bytes = (value: unknown) =>
    new TextEncoder().encode(JSON.stringify(value)).length;
  let remaining = 224001 - bytes(template),
    last = 0;
  for (const [index, slide] of input.slideComposition.slides.entries()) {
    const count = Math.min(5000, remaining);
    slide.text = "x".repeat(count);
    remaining -= count;
    if (count) last = index;
  }
  expect(remaining).toBe(0);
  expect(bytes(template)).toBe(224001);
  const large = {
    ...original,
    draftInput: input,
    script: { language: "de", body: { text: "Separate script" } },
  };
  render(
    <SavedVariantInputs
      api={api}
      creative={creative}
      variant={large}
      notify={vi.fn()}
      onSaved={vi.fn()}
    />,
  );
  expect(
    screen.getByRole("list", { name: "Saved slide sequence" }).children,
  ).toHaveLength(50);
  click("Resume selected variant inputs");
  await screen.findByLabelText("Slide 50 text");
  expect(
    screen.getByRole("button", { name: "Save as new variant" }),
  ).toHaveProperty("disabled", false);
  click("Save as new variant");
  await screen.findByText(/exceeds 224000 UTF-8 bytes/);
  expect(writes()).toHaveLength(0);
  const field = screen.getByLabelText(
    `Slide ${last + 1} text`,
  ) as HTMLTextAreaElement;
  fireEvent.change(field, { target: { value: field.value.slice(1) } });
  click("Save as new variant");
  await waitFor(() => expect(writes()).toHaveLength(1));
  expect(new TextEncoder().encode(writes()[0][1].body).length).toBe(224000);
});
it("keeps typed draft rendering closed even if a producer row contradicts its authoring descriptor", async () => {
  const transport = h.request.getMockImplementation();
  if (!transport) throw Error("Missing transport");
  h.request.mockImplementation((path, init) =>
    path.endsWith("/capabilities")
      ? Promise.resolve({
          capabilities: [
            {
              ...capability(),
              available: true,
              models: [
                {
                  id: "generic-video",
                  label: "Controlled generic transport",
                  operation: "video",
                },
              ],
            },
          ],
        })
      : transport(path, init),
  );
  await builder();
  fireEvent.click(screen.getByRole("checkbox", { name: /Saved sequence/ }));
  click("Initialize slide sequence");
  click("Save draft");
  await screen.findByRole("button", { name: "Save a new draft revision" });
  expect(
    screen.getByRole("button", { name: "Get current quote" }),
  ).toHaveProperty("disabled", true);
  expect(
    h.request.mock.calls.some(
      ([path]) => path.endsWith("/quotes") || path.endsWith("/jobs"),
    ),
  ).toBe(false);
});
it("keeps the unsaved protection after a modified leave-link click opens another tab", async () => {
  await builder();
  click("Initialize slide sequence");
  click("‹ Studio");
  const link = screen.getByRole("link", {
    name: "Leave without saving slides",
  });
  link.addEventListener("click", (event) => event.preventDefault());
  fireEvent.click(link, { ctrlKey: true });
  const event = new Event("beforeunload", { cancelable: true });
  window.dispatchEvent(event);
  expect(event.defaultPrevented).toBe(true);
});
it("warns before a browser refresh loses unsaved resumed card text", async () => {
  render(
    <SavedVariantInputs
      api={api}
      creative={creative}
      variant={saved()}
      notify={vi.fn()}
      onSaved={vi.fn()}
    />,
  );
  click("Resume selected variant inputs");
  await screen.findByLabelText("Slide 1 text");
  fireEvent.change(screen.getByLabelText("Slide 1 text"), {
    target: { value: "Local unsaved card" },
  });
  const event = new Event("beforeunload", { cancelable: true });
  window.dispatchEvent(event);
  expect(event.defaultPrevented).toBe(true);
  click("Cancel resume");
  const after = new Event("beforeunload", { cancelable: true });
  window.dispatchEvent(after);
  expect(after.defaultPrevented).toBe(false);
});

const dirtySlides = () => {
  const event = new Event("beforeunload", { cancelable: true });
  window.dispatchEvent(event);
  return event.defaultPrevented;
};
async function startTypedSlides(notify = vi.fn(), onSaved = vi.fn()) {
  render(<StudioBuilder slug="slideshow" notify={notify} onSaved={onSaved} />);
  await screen.findByRole("checkbox", { name: /Saved sequence/ });
  await waitFor(() =>
    expect(screen.getByRole("button", { name: "Save draft" })).toHaveProperty(
      "disabled",
      false,
    ),
  );
  fireEvent.click(screen.getByRole("checkbox", { name: /Saved sequence/ }));
  click("Initialize slide sequence");
  fireEvent.change(screen.getByLabelText("Slide 1 text"), {
    target: { value: "Private exact caption" },
  });
  return { notify, onSaved };
}
it("refuses initializing an over-limit direct bulk selection without losing a selectable upload", async () => {
  await builder();
  const files = Array.from(
    { length: 12 },
    (_, i) => new File(["png"], `${i}.png`, { type: "image/png" }),
  );
  await act(async () =>
    fireEvent.change(screen.getByLabelText("Controlled upload"), {
      target: { files },
    }),
  );
  expect(screen.getAllByRole("checkbox", { checked: true })).toHaveLength(12);
  expect(
    screen.getByRole("button", { name: "Initialize slide sequence" }),
  ).toHaveProperty("disabled", true);
  expect(
    screen.getByText(/Deselect direct images until at most 10/),
  ).toBeTruthy();
  const checked = screen.getAllByRole("checkbox", { checked: true });
  fireEvent.click(checked[11]);
  fireEvent.click(checked[10]);
  click("Initialize slide sequence");
  expect(screen.getAllByLabelText(/^Slide [0-9]+ text$/)).toHaveLength(10);
  click("Save draft");
  await waitFor(() => expect(writes()).toHaveLength(1));
});
it.each(["held", "failed"])(
  "invalidates typed save authority throughout a %s authoring recheck",
  async (mode) => {
    await startTypedSlides();
    const transport = h.request.getMockImplementation();
    if (!transport) throw Error("Missing controlled transport");
    let finish!: (value: unknown) => void;
    h.request.mockImplementation((path, init) =>
      path.endsWith("/capabilities")
        ? mode === "held"
          ? new Promise((resolve) => {
              finish = resolve;
            })
          : Promise.reject(Error("offline"))
        : transport(path, init),
    );
    await act(async () => click("Check slide authoring support"));
    expect(screen.getByRole("button", { name: "Save draft" })).toHaveProperty(
      "disabled",
      true,
    );
    click("Save draft");
    expect(writes()).toHaveLength(0);
    if (mode === "held")
      await act(async () => finish({ capabilities: [capability()] }));
    else {
      h.request.mockImplementation(transport);
      await act(async () => click(/(Check|Retry) slide authoring support/));
    }
    expect(screen.getByLabelText("Slide 1 text")).toHaveProperty(
      "value",
      "Private exact caption",
    );
    click("Save draft");
    await waitFor(() => expect(writes()).toHaveLength(1));
  },
);
it("ignores older authoring support when media reload starts a newer descriptor read", async () => {
  await startTypedSlides();
  const transport = h.request.getMockImplementation();
  if (!transport) throw Error("Missing controlled transport");
  let finish!: (value: unknown) => void,
    calls = 0;
  h.request.mockImplementation((path, init) => {
    if (path.endsWith("/variants") && init?.method === "POST")
      return Promise.reject(
        new ApiError(
          "CONFLICT",
          "Creative changed. Refresh and try again.",
          409,
        ),
      );
    if (path.endsWith("/capabilities"))
      return ++calls === 1
        ? new Promise((resolve) => {
            finish = resolve;
          })
        : Promise.resolve({ capabilities: [] });
    return transport(path, init);
  });
  await act(async () => click("Save draft"));
  await act(async () => click("Check slide authoring support"));
  await act(async () => click("Reload media choices"));
  await screen.findByText(/Slide authoring unavailable/);
  await act(async () => finish({ capabilities: [capability()] }));
  expect(screen.getByRole("button", { name: "Save draft" })).toHaveProperty(
    "disabled",
    true,
  );
  expect(writes()).toHaveLength(1);
});
it.each([
  "missing",
  "wrong creative",
  "wrong order",
  "wrong text",
  "wrong hash",
])(
  "keeps dirty content and blocks duplicate creation after a %s slide acknowledgement",
  async (mode) => {
    const { notify, onSaved } = await startTypedSlides();
    const transport = h.request.getMockImplementation();
    if (!transport) throw Error("Missing controlled transport");
    h.request.mockImplementation(async (path, init) => {
      const result = await transport(path, init);
      if (path.endsWith("/variants") && init?.method === "POST") {
        if (mode === "missing") return {};
        if (mode === "wrong creative") result.variant.creativeId = id(99);
        if (mode === "wrong order")
          result.variant.input.slideComposition.slides.reverse();
        if (mode === "wrong text")
          result.variant.input.slideComposition.slides[0].text = "Changed";
        if (mode === "wrong hash") result.variant.inputHash = "b".repeat(64);
      }
      return result;
    });
    await act(async () => click("Save draft"));
    expect(notify).not.toHaveBeenCalled();
    expect(onSaved).not.toHaveBeenCalled();
    expect(dirtySlides()).toBe(true);
    expect(screen.getByRole("button", { name: "Save draft" })).toHaveProperty(
      "disabled",
      true,
    );
    expect(screen.getByText(/could not be verified/)).toBeTruthy();
    expect(screen.getByLabelText("Slide 1 text")).toHaveProperty(
      "value",
      "Private exact caption",
    );
  },
);

it.each([
  ["en", 1, true],
  ["es", 1, false],
  ["en", 2, false],
] as const)(
  "checks a server-resolved default language %s v%d against the reviewed preference",
  async (language, version, accepted) => {
    const { onSaved } = await startTypedSlides();
    const transport = h.request.getMockImplementation();
    if (!transport) throw Error("Missing controlled transport");
    h.request.mockImplementation(async (path: string, init?: RequestInit) => {
      const result = await transport(path, init);
      if (path.endsWith("/variants") && init?.method === "POST") {
        const command = createVariantSchema.parse(
          JSON.parse(String(init.body)),
        );
        expect(command.languagePreference).toEqual({
          language: "en",
          version: 1,
        });
        const writingLanguage = {
          source: "default" as const,
          version,
          language,
        };
        result.variant.writingLanguage = writingLanguage;
        result.variant.inputHash = hashCreativeInput({
          creativeId: creative.id,
          parentVariantId: null,
          draftInput: command.input,
          script: command.script ?? null,
          language,
          writingLanguage,
        });
      }
      return result;
    });
    await act(async () => click("Save draft"));
    expect(onSaved).toHaveBeenCalledTimes(accepted ? 1 : 0);
    expect(dirtySlides()).toBe(!accepted);
  },
);

it.each([false, undefined])(
  "refuses typed child admission when page authority is %s",
  async (authority) => {
    h.recoveryAllowed = authority;
    const notify = vi.fn(),
      onSaved = vi.fn();
    render(
      <SavedVariantInputs
        api={api}
        creative={creative}
        variant={saved()}
        notify={notify}
        onSaved={onSaved}
      />,
    );
    click("Resume selected variant inputs");
    await screen.findByLabelText("Slide 1 text");
    click("Save as new variant");
    await screen.findByText(/Page recovery is unavailable/);
    expect(writes()).toHaveLength(0);
    expect(notify).not.toHaveBeenCalled();
    expect(onSaved).not.toHaveBeenCalled();
    expect(sessionStorage.length).toBe(0);
  },
);

it("refuses typed child dispatch without an admitted hold and creates no false receipt", async () => {
  h.rejectHold = true;
  render(
    <SavedVariantInputs
      api={api}
      creative={creative}
      variant={saved()}
      notify={vi.fn()}
      onSaved={vi.fn()}
    />,
  );
  click("Resume selected variant inputs");
  await screen.findByLabelText("Slide 1 text");
  click("Save as new variant");
  await screen.findByText(/Page recovery is unavailable/);
  expect(writes()).toHaveLength(0);
  expect(sessionStorage.length).toBe(0);
});
