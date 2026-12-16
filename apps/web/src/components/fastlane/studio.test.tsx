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
import type { ComponentProps, ReactNode } from "react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { uploadCreativeMedia } from "@/modules/creative/client/workspace-client";
import { createVariantSchema } from "@/modules/creative/domain/contracts";
import {
  canonicalCreationJson,
  variantCreationIntent,
} from "@/modules/creative/domain/variant-creation";
import { MediaSetEditor } from "./media-set-editor";
import { Studio, synchronizeStudioScriptDraft } from "./studio";

beforeEach(() => sessionStorage.clear());
type TestWorkspace = {
  status: "ready";
  actor: { id: string };
  selectedWorkspace: { id: string; name: string };
  generation: number;
  current: () => TestWorkspace;
};

const { request, identityWorkspace, authState } = vi.hoisted(() => {
  const state: {
    request: ReturnType<
      typeof vi.fn<(path: string, init?: RequestInit) => Promise<unknown>>
    >;
    snapshot: TestWorkspace;
  } = {
    request: vi.fn<(path: string, init?: RequestInit) => Promise<unknown>>(),
    snapshot: undefined as never,
  };
  const authState = {
    sessionId: "session-test",
    isLoaded: true,
    isSignedIn: true,
  };
  state.snapshot = {
    status: "ready",
    actor: { id: "actor-1" },
    selectedWorkspace: { id: "workspace-1", name: "Workspace" },
    generation: 1,
    current: () => state.snapshot,
  };
  return { request: state.request, identityWorkspace: state, authState };
});

vi.mock("@/components/providers/workspace-provider", () => ({
  useWorkspace: () => identityWorkspace.snapshot,
}));

vi.mock("@clerk/nextjs", () => ({
  useAuth: () => authState,
}));

vi.mock("@/lib/client/api-fetch", async (original) => ({
  ...(await original<typeof import("@/lib/client/api-fetch")>()),
  useWorkspaceApi: () => ({
    request: (path: string, init?: RequestInit) => request(path, init),
    isCurrent: () => true,
  }),
}));

vi.mock("@/modules/creative/presentation/studio-builder", () => ({
  StudioBuilder: () => null,
}));

const libraryUpload = vi.hoisted(() => ({
  onFiles: null as null | ((files: File[]) => void),
}));
vi.mock("./app", () => ({
  UploadArea: ({ onFiles }: { onFiles: (files: File[]) => void }) => {
    libraryUpload.onFiles = onFiles;
    return (
      <button
        type="button"
        onClick={() =>
          onFiles([new File(["image"], "image.png", { type: "image/png" })])
        }
      >
        Test upload library file
      </button>
    );
  },
}));
vi.mock("@/modules/creative/client/workspace-client", async (original) => ({
  ...(await original<
    typeof import("@/modules/creative/client/workspace-client")
  >()),
  uploadCreativeMedia: vi.fn(),
}));

vi.mock("next/image", () => ({
  default: ({
    unoptimized: _unoptimized,
    ...props
  }: ComponentProps<"img"> & { unoptimized?: boolean }) => (
    // biome-ignore lint/performance/noImgElement: Test adapter for the mocked next/image component.
    <img {...props} alt={props.alt ?? ""} />
  ),
}));

vi.mock("next/link", () => ({
  default: ({
    href,
    children,
    ...props
  }: ComponentProps<"a"> & { href: string }) => (
    <a href={href} {...props}>
      {children}
    </a>
  ),
}));

vi.mock("./ui", () => ({
  Button: ({
    children,
    href,
    disabled,
    onClick,
    type = "button",
  }: ComponentProps<"button"> & { href?: string }) =>
    href ? (
      <a href={href}>{children}</a>
    ) : (
      <button type={type} disabled={disabled} onClick={onClick}>
        {children}
      </button>
    ),
  Empty: ({
    title,
    description,
    children,
  }: {
    title: string;
    description: string;
    children?: ReactNode;
  }) => (
    <div>
      <h2>{title}</h2>
      <p>{description}</p>
      {children}
    </div>
  ),
  Icon: () => null,
  Modal: ({
    title,
    children,
    onClose,
  }: {
    title: string;
    children: ReactNode;
    onClose?: () => void;
  }) => (
    <div role="dialog" aria-label={title}>
      {onClose && (
        <button type="button" onClick={onClose}>
          Close detail
        </button>
      )}
      {children}
    </div>
  ),
  PageHeader: ({
    title,
    children,
  }: {
    title: string;
    children?: ReactNode;
  }) => (
    <header>
      <h1>{title}</h1>
      {children}
    </header>
  ),
  Pills: () => null,
  ReferenceImage: () => null,
  Tabs: () => null,
}));

const creative = {
  id: "creative-1",
  title: "Saved draft",
  formatKey: "slideshow",
  modeKey: "slideshow",
  version: 1,
  createdAt: "2026-10-29T00:00:00.000Z",
};

describe("Studio catalog AI mode availability", () => {
  afterEach(cleanup);

  beforeEach(() => {
    request.mockReset();
  });

  it("keeps a mismatched video entry off the Wall of Text image card", async () => {
    request.mockImplementation((path: string) => {
      if (path.endsWith("/creative/capabilities"))
        return Promise.resolve({
          capabilities: [
            { formatKey: "wall-of-text", modeKey: "video", available: true },
            {
              formatKey: "wall-of-text",
              modeKey: "image",
              available: false,
              reason: "Static composition is unavailable.",
            },
          ],
        });
      if (path.includes("/creative/creatives?"))
        return Promise.resolve({ creatives: [], nextCursor: null });
      throw Error(`Unexpected catalog request: ${path}`);
    });
    render(<Studio path="/studio/create" notify={vi.fn()} />);
    await waitFor(() =>
      expect(
        screen.getByRole("heading", { name: "Wall of Text" }).closest("a")
          ?.textContent,
      ).toContain("Static composition is unavailable."),
    );
    expect(
      screen.getByRole("heading", { name: "Videos" }).closest("a")?.textContent,
    ).not.toContain("Animate a still");
    expect(
      screen.getByRole("heading", { name: "Images" }).closest("a")?.textContent,
    ).toContain("approved Brand image");
  });

  it.each([
    { enabledMode: "ai:image", enabledName: "Images", blockedName: "Videos" },
    { enabledMode: "ai:video", enabledName: "Videos", blockedName: "Images" },
  ])(
    "matches $enabledMode without borrowing the other AI mode's availability",
    async ({ enabledMode, enabledName, blockedName }) => {
      // Runtime capabilities use the canonical format key plus an exact mode;
      // the two catalog links retain their public query-specific identities.
      request.mockImplementation((path: string) => {
        if (path.endsWith("/creative/capabilities"))
          return Promise.resolve({
            capabilities: [
              ...["ai:video", "ai:image"].map((modeKey) => ({
                formatKey: "ai",
                modeKey,
                available: modeKey === enabledMode,
                reason:
                  modeKey === enabledMode
                    ? undefined
                    : `${blockedName} generation is not configured for this workspace.`,
                models: [
                  modeKey === "ai:image"
                    ? {
                        id: "openai-brand-image",
                        label: "Brand reference image",
                        operation: "image",
                      }
                    : {
                        id: "replicate-video",
                        label: "Configured video",
                        operation: "video",
                      },
                ],
                options: [],
              })),
              {
                formatKey: "slideshow",
                modeKey: "slideshow",
                available: false,
                reason: "Slideshow composition is unavailable.",
              },
            ],
          });
        if (path.includes("/creative/creatives?"))
          return Promise.resolve({ creatives: [], nextCursor: null });
        throw new Error(`Unexpected catalog request: ${path}`);
      });

      render(<Studio path="/studio/create" notify={vi.fn()} />);
      await waitFor(() => {
        const enabledCard = screen
          .getByRole("heading", { name: enabledName })
          .closest("a");
        const blockedCard = screen
          .getByRole("heading", { name: blockedName })
          .closest("a");
        expect(enabledCard?.textContent).toContain(
          "Configured · quote required",
        );
        expect(blockedCard?.textContent).toContain(
          `${blockedName} generation is not configured for this workspace.`,
        );
        expect(blockedCard?.textContent).not.toContain(
          "Configured · quote required",
        );
        expect(enabledCard?.getAttribute("href")).toBe(
          `/studio/create/ai?tab=${enabledName.toLowerCase()}`,
        );
        expect(blockedCard?.getAttribute("href")).toBe(
          `/studio/create/ai?tab=${blockedName.toLowerCase()}`,
        );
        expect(
          screen.getByRole("heading", { name: "Slideshow" }).closest("a")
            ?.textContent,
        ).toContain("Slideshow composition is unavailable.");
      });
    },
  );
});

const initialScriptText = "First line\nSecond line";
const revisedScriptText = "Edited opening: First line\nSecond line";
const reloadedScriptText = "Updated revision after reload";

describe("Studio script revision editor", () => {
  afterEach(cleanup);

  beforeEach(() => {
    request.mockReset();
    Object.assign(authState, {
      sessionId: "session-test",
      isLoaded: true,
      isSignedIn: true,
    });
    identityWorkspace.snapshot = {
      ...identityWorkspace.snapshot,
      status: "ready",
      actor: { id: "actor-1" },
      selectedWorkspace: { id: "workspace-1", name: "Workspace" },
      generation: 1,
    };
    let variantRead = 0;
    let detailVersion = 2;
    request.mockImplementation((path: string, init?: RequestInit) => {
      if (path.includes("/creative/creatives?") && !init?.method) {
        return Promise.resolve({ creatives: [creative], nextCursor: null });
      }
      if (path.endsWith("/creative/media?limit=100")) {
        return Promise.resolve({ media: [] });
      }
      if (path.endsWith("/creative/sets?limit=100")) {
        return Promise.resolve({ sets: [] });
      }
      if (path.endsWith("/creative/creatives/creative-1")) {
        return Promise.resolve({
          creative: { ...creative, version: detailVersion },
        });
      }
      if (path.endsWith("/creative/creatives/creative-1/variants")) {
        const text =
          variantRead++ === 0 ? initialScriptText : reloadedScriptText;
        return Promise.resolve({
          variants: [
            {
              id: "variant-1",
              creativeId: creative.id,
              parentVariantId: null,
              lifecycle: "draft",
              draftInput: {},
              submittedInput: null,
              inputHash: null,
              version: 1,
              createdAt: creative.createdAt,
              script: {
                id: "script-1",
                revision: variantRead,
                language: "en",
                body: { text },
              },
              annotation: null,
              job: null,
            },
          ],
        });
      }
      if (
        path.endsWith("/creative/creatives/creative-1/scripts") &&
        init?.method === "POST"
      ) {
        detailVersion = 3;
        return Promise.resolve({ script: { body: "saved" } });
      }
      throw new Error(`Unexpected Studio request: ${path}`);
    });
  });

  it("ignores delayed hydration for the same variant while its editor is dirty", () => {
    const currentDraft = {
      variantId: "variant-1",
      dirty: true,
      expectedCreativeVersion: 1,
    };
    const delayedRead = synchronizeStudioScriptDraft(currentDraft, {
      id: "variant-1",
      script: { body: { text: initialScriptText } },
    });

    expect(delayedRead).toEqual({
      draft: currentDraft,
      variantChanged: false,
    });

    expect(
      synchronizeStudioScriptDraft(
        {
          variantId: "variant-1",
          dirty: false,
          expectedCreativeVersion: null,
        },
        {
          id: "variant-1",
          script: { body: { text: reloadedScriptText } },
        },
      ),
    ).toMatchObject({ scriptText: reloadedScriptText, variantChanged: false });

    expect(
      synchronizeStudioScriptDraft(currentDraft, {
        id: "variant-2",
        script: { body: { text: "Other variant script" } },
      }),
    ).toEqual({
      draft: {
        variantId: "variant-2",
        dirty: false,
        expectedCreativeVersion: null,
      },
      scriptText: "Other variant script",
      variantChanged: true,
    });
  });

  it("writes a separate script revision in the recorded language of a scriptless draft", async () => {
    const original = request.getMockImplementation();
    if (!original) throw Error("Missing transport");
    request.mockImplementation((path: string, init?: RequestInit) => {
      if (path.endsWith("/creative/creatives/creative-1/variants"))
        return Promise.resolve({
          variants: [
            {
              id: "variant-1",
              creativeId: creative.id,
              parentVariantId: null,
              lifecycle: "draft",
              input: {},
              createdAt: creative.createdAt,
              script: null,
              writingLanguage: {
                language: "fr",
                source: "workspace",
                version: 3,
              },
            },
          ],
        });
      return original(path, init);
    });
    render(<Studio path="/studio/library" notify={vi.fn()} />);
    fireEvent.click(await screen.findByRole("button", { name: /Saved draft/ }));
    await screen.findByRole("option", { name: /Variant 1/ });
    fireEvent.click(
      await screen.findByRole("button", { name: "New script revision" }),
    );
    fireEvent.change(
      screen.getByRole("textbox", { name: "New script revision" }),
      { target: { value: "Texte de remplacement" } },
    );
    fireEvent.click(screen.getByRole("button", { name: "Save new revision" }));
    await waitFor(() =>
      expect(request).toHaveBeenCalledWith(
        expect.stringContaining("/creative/creatives/creative-1/scripts"),
        expect.objectContaining({
          method: "POST",
          body: JSON.stringify({
            expectedCreativeVersion: 2,
            body: "Texte de remplacement",
            language: "fr",
          }),
        }),
      ),
    );
  });

  it("opens the stored text body, posts plain text, and reads the new revision", async () => {
    const view = render(<Studio path="/studio/library" notify={vi.fn()} />);

    fireEvent.click(await screen.findByRole("button", { name: /Saved draft/ }));
    await screen.findByRole("option", { name: /Variant 1/ });
    fireEvent.click(
      await screen.findByRole("button", { name: "New script revision" }),
    );

    const editor = screen.getByRole("textbox", {
      name: "New script revision",
    });
    expect(editor).toHaveProperty("value", initialScriptText);
    fireEvent.change(editor, { target: { value: revisedScriptText } });

    identityWorkspace.snapshot = { ...identityWorkspace.snapshot };
    view.rerender(<Studio path="/studio/library" notify={vi.fn()} />);

    expect(editor).toHaveProperty("value", revisedScriptText);
    expect(
      request.mock.calls.filter(([path]) =>
        String(path).endsWith("/creative/creatives/creative-1/variants"),
      ),
    ).toHaveLength(1);

    fireEvent.click(screen.getByRole("button", { name: "Save new revision" }));

    await waitFor(() => {
      expect(request).toHaveBeenCalledWith(
        expect.stringContaining("/creative/creatives/creative-1/scripts"),
        expect.objectContaining({
          method: "POST",
          body: JSON.stringify({
            expectedCreativeVersion: 2,
            body: revisedScriptText,
            language: "en",
          }),
        }),
      );
    });

    await screen.findByRole("button", { name: "New script revision" });
    fireEvent.click(
      screen.getByRole("button", { name: "New script revision" }),
    );
    expect(
      screen.getByRole("textbox", { name: "New script revision" }),
    ).toHaveProperty("value", reloadedScriptText);
  });
});

describe("reopened Custom source drafts", () => {
  afterEach(() => {
    cleanup();
    authState.sessionId = "session-test";
    authState.isLoaded = true;
    authState.isSignedIn = true;
  });
  const custom = {
    ...creative,
    formatKey: "custom",
    modeKey: "image",
    title: "Custom source",
  };
  const annotation = (
    revision: number,
    caption: string,
    feedback: "good" | "not_for_us" | null = null,
  ) => ({
    revisionId: `annotation-${revision}`,
    revision,
    caption,
    feedback,
    headVersion: revision,
  });
  const variant = (
    id: string,
    caption: string,
    revision = 1,
    feedback: "good" | "not_for_us" | null = null,
  ) => ({
    id,
    creativeId: custom.id,
    parentVariantId: null,
    lifecycle: "draft",
    draftInput: {
      formatKey: "custom",
      modeKey: "image",
      media: [{ assetId: "media-exact", version: 4 }],
    },
    submittedInput: null,
    inputHash: null,
    version: 1,
    createdAt: custom.createdAt,
    script: null,
    annotation: annotation(revision, caption, feedback),
    job: null,
  });
  function setup(
    resolveAnnotation?: (path: string, init?: RequestInit) => Promise<unknown>,
    variants = [variant("variant-custom", "Saved caption")],
  ) {
    let currentRevision = 1;
    let currentCaption = "Saved caption";
    let currentFeedback: "good" | "not_for_us" | null = null;
    request.mockReset();
    identityWorkspace.snapshot = {
      ...identityWorkspace.snapshot,
      status: "ready",
      actor: { id: "actor-1" },
      selectedWorkspace: { id: "workspace-1", name: "Workspace" },
      generation: 1,
    };
    request.mockImplementation((path: string, init?: RequestInit) => {
      if (path.includes("/creative/creatives?") && !init?.method)
        return Promise.resolve({ creatives: [custom], nextCursor: null });
      if (path.endsWith(`/creative/creatives/${custom.id}`))
        return Promise.resolve({ creative: custom });
      if (path.endsWith(`/creative/creatives/${custom.id}/variants`))
        return Promise.resolve({
          variants: variants.map((item) =>
            item.id === "variant-custom"
              ? variant(
                  item.id,
                  currentCaption,
                  currentRevision,
                  currentFeedback,
                )
              : item,
          ),
        });
      if (
        path.includes("/creative/media?") &&
        !path.includes("/media/media-exact/")
      )
        return Promise.resolve({ media: [], nextCursor: null });
      if (path.includes("/creative/sets?"))
        return Promise.resolve({ sets: [] });
      if (path.includes("/creative/media/media-exact/access?version=4"))
        return Promise.resolve({
          url: `https://private.example/read-${currentRevision}`,
        });
      if (
        path.includes("/creative/variants/") &&
        path.endsWith("/annotations") &&
        init?.method === "PATCH"
      ) {
        if (resolveAnnotation) return resolveAnnotation(path, init);
        const body = JSON.parse(String(init.body)) as {
          caption: string;
          feedback: "good" | "not_for_us" | null;
        };
        currentRevision++;
        currentCaption = body.caption;
        currentFeedback = body.feedback;
        return Promise.resolve({
          annotation: {
            ...annotation(currentRevision, currentCaption, currentFeedback),
            createdAt: "2026-10-29T00:00:00.000Z",
          },
        });
      }
      throw new Error(`Unexpected Custom Studio request: ${path}`);
    });
  }

  it("uses the mounted variant input response for exact Custom preview and attachment", async () => {
    setup();
    const { draftInput, ...stored } = variant(
      "mounted-custom",
      "Saved caption",
    );
    const original = request.getMockImplementation();
    request.mockImplementation((path, init) => {
      if (path.endsWith(`/creative/creatives/${custom.id}/variants`))
        return Promise.resolve({
          variants: [{ ...stored, input: draftInput }],
        });
      if (path.includes("/custom-attachment?"))
        return Promise.reject(
          Object.assign(new Error("No saved attachment"), { status: 404 }),
        );
      if (!original) throw Error("Fixture unavailable");
      return original(path, init);
    });
    render(<Studio path="/studio/library" notify={vi.fn()} />);
    fireEvent.click(
      await screen.findByRole("button", { name: /Custom source/ }),
    );
    await screen.findByRole("img", { name: "Saved Custom source" });
    await screen.findByRole("button", { name: "Attach source without AI" });
    expect(
      request.mock.calls.some(([path]) =>
        path.includes("/creative/media/media-exact/access?version=4"),
      ),
    ).toBe(true);
    expect(
      screen.queryByText(
        "Save one supported Custom source before attaching it.",
      ),
    ).toBeNull();
  });

  it.each(["pending", "unavailable"])(
    "suppresses scheduling from a persisted Custom attachment while its proof read is %s",
    async (state) => {
      const attached = {
        ...variant("attached-custom", "Saved caption"),
        customAttachmentId: "22222222-2222-4222-8222-222222222222",
      };
      setup(undefined, [attached]);
      const original = request.getMockImplementation();
      request.mockImplementation((path, init) => {
        if (path.includes("/custom-attachment?"))
          return state === "pending"
            ? new Promise(() => {})
            : Promise.reject(
                Object.assign(new Error("Proof unavailable"), { status: 503 }),
              );
        if (!original) throw Error("Fixture unavailable");
        return original(path, init);
      });
      render(<Studio path="/studio/library" notify={vi.fn()} />);
      fireEvent.click(
        await screen.findByRole("button", { name: /Custom source/ }),
      );
      await screen.findByRole("img", { name: "Saved Custom source" });
      if (state === "pending")
        await screen.findByText("Checking saved attachment…");
      else await screen.findByText("Proof unavailable");
      expect(
        screen.queryByRole("button", { name: "Schedule post" }),
      ).toBeNull();
      expect(
        request.mock.calls.some(([, init]) => init?.method === "POST"),
      ).toBe(false);
    },
  );

  it("reopens the exact authorized source and reloads the saved caption and feedback revision", async () => {
    setup();
    const notify = vi.fn();
    const view = render(<Studio path="/studio/library" notify={notify} />);
    fireEvent.click(
      await screen.findByRole("button", { name: /Custom source/ }),
    );
    expect(
      (
        await screen.findByRole("img", { name: "Saved Custom source" })
      ).getAttribute("src"),
    ).toBe("https://private.example/read-1");
    const caption = screen.getByRole("textbox", { name: "Caption" });
    fireEvent.change(caption, { target: { value: "Updated caption" } });
    fireEvent.change(screen.getByRole("combobox", { name: "Feedback" }), {
      target: { value: "good" },
    });
    fireEvent.click(
      screen.getByRole("button", { name: /Save caption and feedback/ }),
    );
    await waitFor(() =>
      expect(notify).toHaveBeenCalledWith(
        "Caption and feedback revision saved.",
      ),
    );
    fireEvent.click(screen.getByRole("button", { name: "Close detail" }));
    fireEvent.click(screen.getByRole("button", { name: /Custom source/ }));
    expect(
      (
        await screen.findByRole("img", { name: "Saved Custom source" })
      ).getAttribute("src"),
    ).toBe("https://private.example/read-2");
    expect(screen.getByRole("textbox", { name: "Caption" })).toHaveProperty(
      "value",
      "Updated caption",
    );
    expect(screen.getByRole("combobox", { name: "Feedback" })).toHaveProperty(
      "value",
      "good",
    );
    expect(
      request.mock.calls.filter(([path]) =>
        String(path).includes("/creative/media/media-exact/access?version=4"),
      ),
    ).toHaveLength(2);
  });

  it("suppresses a deferred annotation completion after the same-user Clerk session changes", async () => {
    let resolve!: (value: unknown) => void;
    const pending = new Promise<unknown>((done) => {
      resolve = done;
    });
    setup(() => pending);
    const notify = vi.fn();
    const view = render(<Studio path="/studio/library" notify={notify} />);
    fireEvent.click(
      await screen.findByRole("button", { name: /Custom source/ }),
    );
    await screen.findByRole("textbox", { name: "Caption" });
    fireEvent.change(screen.getByRole("textbox", { name: "Caption" }), {
      target: { value: "Pending caption" },
    });
    fireEvent.click(
      screen.getByRole("button", { name: /Save caption and feedback/ }),
    );
    await waitFor(() =>
      expect(
        request.mock.calls.some(
          ([path, init]) =>
            String(path).endsWith(
              "/creative/variants/variant-custom/annotations",
            ) && (init as RequestInit)?.method === "PATCH",
        ),
      ).toBe(true),
    );
    authState.sessionId = "session-replaced";
    view.rerender(<Studio path="/studio/library" notify={notify} />);
    await waitFor(() =>
      expect(
        request.mock.calls.filter(([path]) =>
          String(path).endsWith(`/creative/creatives/${custom.id}`),
        ).length,
      ).toBeGreaterThan(1),
    );
    await act(async () => {
      resolve({
        annotation: {
          ...annotation(2, "Pending caption"),
          createdAt: "2026-10-29T00:00:00.000Z",
        },
      });
    });
    expect(notify).not.toHaveBeenCalledWith(
      "Caption and feedback revision saved.",
    );
    expect(
      await screen.findByRole("textbox", { name: "Caption" }),
    ).toHaveProperty("value", "Saved caption");
  });

  it.each([
    ["Clerk loading", { isLoaded: false, isSignedIn: true }],
    ["Clerk signed out", { isLoaded: true, isSignedIn: false }],
  ] as const)(
    "suppresses a pending annotation while the retained session is %s",
    async (_state, authUpdate) => {
      let resolve!: (value: unknown) => void;
      const pending = new Promise<unknown>((done) => {
        resolve = done;
      });
      setup(() => pending);
      const notify = vi.fn();
      const view = render(<Studio path="/studio/library" notify={notify} />);
      fireEvent.click(
        await screen.findByRole("button", { name: /Custom source/ }),
      );
      await screen.findByRole("textbox", { name: "Caption" });
      fireEvent.change(screen.getByRole("textbox", { name: "Caption" }), {
        target: { value: "Pending caption" },
      });
      fireEvent.click(
        screen.getByRole("button", { name: /Save caption and feedback/ }),
      );
      await waitFor(() =>
        expect(
          request.mock.calls.some(
            ([path, init]) =>
              String(path).endsWith(
                "/creative/variants/variant-custom/annotations",
              ) && (init as RequestInit)?.method === "PATCH",
          ),
        ).toBe(true),
      );
      Object.assign(authState, authUpdate);
      view.rerender(<Studio path="/studio/library" notify={notify} />);
      await act(async () => {
        resolve({
          annotation: {
            ...annotation(2, "Pending caption"),
            createdAt: "2026-10-29T00:00:00.000Z",
          },
        });
      });
      expect(notify).not.toHaveBeenCalledWith(
        "Caption and feedback revision saved.",
      );
      expect(screen.queryByRole("textbox", { name: "Caption" })).toBeNull();
    },
  );

  it("suppresses a deferred annotation rejection after changing variants", async () => {
    let reject!: (error: Error) => void;
    const pending = new Promise<unknown>((_resolve, fail) => {
      reject = fail;
    });
    setup(
      () => pending,
      [
        variant("variant-one", "First variant"),
        variant("variant-two", "Second variant"),
      ],
    );
    const notify = vi.fn();
    render(<Studio path="/studio/library" notify={notify} />);
    fireEvent.click(
      await screen.findByRole("button", { name: /Custom source/ }),
    );
    await waitFor(() =>
      expect(screen.getByRole("textbox", { name: "Caption" })).toHaveProperty(
        "value",
        "First variant",
      ),
    );
    fireEvent.change(screen.getByRole("textbox", { name: "Caption" }), {
      target: { value: "Late old variant caption" },
    });
    fireEvent.click(
      screen.getByRole("button", { name: /Save caption and feedback/ }),
    );
    await waitFor(() =>
      expect(
        request.mock.calls.some(
          ([path, init]) =>
            String(path).endsWith(
              "/creative/variants/variant-one/annotations",
            ) && (init as RequestInit)?.method === "PATCH",
        ),
      ).toBe(true),
    );
    fireEvent.change(screen.getByLabelText("Saved variant"), {
      target: { value: "variant-two" },
    });
    await waitFor(() =>
      expect(screen.getByRole("textbox", { name: "Caption" })).toHaveProperty(
        "value",
        "Second variant",
      ),
    );
    await act(async () => {
      reject(new Error("Stale variant annotation failure"));
    });
    expect(notify).not.toHaveBeenCalledWith(
      "Caption and feedback revision saved.",
    );
    expect(screen.queryByText("Stale variant annotation failure")).toBeNull();
    expect(screen.getByRole("textbox", { name: "Caption" })).toHaveProperty(
      "value",
      "Second variant",
    );
  });
});

describe("Studio reusable media sets", () => {
  afterEach(cleanup);
  const image = (id: string, version = 1) => ({
    id,
    version,
    status: "ready",
    mediaType: "image",
    mimeType: "image/png",
    bytes: 20,
  });
  const saved = {
    id: "set-a",
    name: "Launch",
    mediaType: "image",
    version: 3,
    members: [
      { mediaId: "one", mediaVersion: 2, position: 0 },
      { mediaId: "two", mediaVersion: 1, position: 1 },
    ],
  };
  beforeEach(() => {
    request.mockReset();
    Object.assign(authState, {
      sessionId: "session-test",
      isLoaded: true,
      isSignedIn: true,
    });
    identityWorkspace.snapshot = {
      ...identityWorkspace.snapshot,
      generation: 1,
      selectedWorkspace: { id: "workspace-1", name: "Workspace" },
    };
    request.mockImplementation((path, init) => {
      if (init?.method === "POST" && path.endsWith("/sets"))
        return Promise.resolve({ set: saved });
      if (path.includes("/creatives?"))
        return Promise.resolve({ creatives: [], nextCursor: null });
      if (path.includes("/media?"))
        return Promise.resolve({
          media: [
            image("one", 9),
            image("two"),
            image("three"),
            { ...image("video"), mediaType: "video" },
            ...(path.includes("cursor=") ? [image("older-image", 7)] : []),
          ],
          nextCursor: path.includes("cursor=") ? null : "next-page",
        });
      if (path.includes("/sets?"))
        return Promise.resolve({
          sets: path.includes("cursor=")
            ? [saved, { ...saved, id: "older-set", name: "Older set" }]
            : [saved],
          nextCursor: path.includes("cursor=") ? null : "older-sets",
        });
      if (path.endsWith("/sets/set-a"))
        return Promise.resolve(
          init?.method === "DELETE" ? { archived: true } : { set: saved },
        );
      throw Error(path);
    });
  });
  it("inspects exact members and saves reordered name changes with the read version", async () => {
    render(<Studio path="/studio/library" notify={vi.fn()} />);
    fireEvent.click(
      await screen.findByRole("button", { name: "Edit set Launch" }),
    );
    const name = await screen.findByRole("textbox", { name: "Set name" });
    fireEvent.change(name, { target: { value: "Renamed" } });
    fireEvent.click(screen.getByRole("button", { name: "Move two up" }));
    fireEvent.click(screen.getByRole("button", { name: "Save set changes" }));
    await waitFor(() =>
      expect(request).toHaveBeenCalledWith(
        expect.stringContaining("/sets/set-a"),
        expect.objectContaining({
          method: "PATCH",
          body: JSON.stringify({
            expectedVersion: 3,
            name: "Renamed",
            members: [
              { mediaId: "two", mediaVersion: 1, position: 0 },
              { mediaId: "one", mediaVersion: 2, position: 1 },
            ],
          }),
        }),
      ),
    );
  });
  it.each([
    ["media", "next-page"],
    ["sets", "older-sets"],
  ])("loads next %s with its exact cursor", async (kind, cursor) => {
    render(<Studio path="/studio/library" notify={vi.fn()} />);
    fireEvent.click(
      await screen.findByRole("button", { name: `Load more ${kind}` }),
    );
    await waitFor(() =>
      expect(request).toHaveBeenCalledWith(
        expect.stringContaining(`cursor=${cursor}`),
        expect.any(Object),
      ),
    );
    expect(
      screen.queryByRole("button", { name: `Load more ${kind}` }),
    ).toBeNull();
    if (kind === "media")
      expect(screen.getByText("Media older-image")).toBeTruthy();
    else
      expect(
        screen.getByRole("button", { name: "Edit set Older set" }),
      ).toBeTruthy();
  });
  it("changes only compatible members and preserves explicit exact versions", async () => {
    render(<Studio path="/studio/library" notify={vi.fn()} />);
    fireEvent.click(
      await screen.findByRole("button", { name: "Edit set Launch" }),
    );
    await screen.findByRole("textbox", { name: "Set name" });
    expect(screen.queryByRole("button", { name: /Add video/ })).toBeNull();
    expect(
      screen.queryByRole("button", { name: "Add one version 9" }),
    ).toBeNull();
    fireEvent.click(screen.getByRole("button", { name: "Remove two" }));
    fireEvent.click(
      screen.getByRole("button", { name: "Add three version 1" }),
    );
    fireEvent.click(screen.getByRole("button", { name: "Save set changes" }));
    await waitFor(() =>
      expect(request).toHaveBeenCalledWith(
        expect.stringContaining("/sets/set-a"),
        expect.objectContaining({
          method: "PATCH",
          body: JSON.stringify({
            expectedVersion: 3,
            name: "Launch",
            members: [
              { mediaId: "one", mediaVersion: 2, position: 0 },
              { mediaId: "three", mediaVersion: 1, position: 1 },
            ],
          }),
        }),
      ),
    );
    await waitFor(() =>
      expect(
        screen.queryByRole("dialog", { name: "Edit media set" }),
      ).toBeNull(),
    );
    expect(
      request.mock.calls.filter(([path]) => path.includes("/sets?")),
    ).toHaveLength(2);
  });
  it("requires confirmation to archive and reloads the list afterward", async () => {
    const base = request.getMockImplementation();
    if (!base) throw Error("Missing test transport");
    let archived = false;
    request.mockImplementation((path, init) => {
      if (init?.method === "DELETE") {
        archived = true;
        return Promise.resolve({ archived: true });
      }
      if (archived && path.includes("/sets?"))
        return Promise.resolve({ sets: [] });
      return base(path, init);
    });
    render(<Studio path="/studio/library" notify={vi.fn()} />);
    fireEvent.click(
      await screen.findByRole("button", { name: "Edit set Launch" }),
    );
    fireEvent.click(await screen.findByRole("button", { name: "Archive set" }));
    expect(
      request.mock.calls.some(([, init]) => init?.method === "DELETE"),
    ).toBe(false);
    fireEvent.click(screen.getByRole("button", { name: "Keep set" }));
    expect(
      screen.queryByRole("button", { name: "Confirm archive set" }),
    ).toBeNull();
    fireEvent.click(screen.getByRole("button", { name: "Archive set" }));
    fireEvent.click(
      screen.getByRole("button", { name: "Confirm archive set" }),
    );
    await screen.findByText("No media sets");
    expect(request).toHaveBeenCalledWith(
      expect.stringContaining("/sets/set-a"),
      expect.objectContaining({
        method: "DELETE",
        body: JSON.stringify({ expectedVersion: 3 }),
      }),
    );
  });
  it("blocks repeat writes after a conflict until the authoritative set is reloaded", async () => {
    const base = request.getMockImplementation();
    if (!base) throw Error("Missing test transport");
    let conflicted = false;
    request.mockImplementation((path, init) => {
      if (init?.method === "PATCH" && !conflicted) {
        conflicted = true;
        return Promise.reject(
          Object.assign(Error("Set changed in another tab"), { status: 409 }),
        );
      }
      if (conflicted && path.endsWith("/sets/set-a") && !init?.method)
        return Promise.resolve({
          set: { ...saved, version: 5, name: "Other editor" },
        });
      return base(path, init);
    });
    render(<Studio path="/studio/library" notify={vi.fn()} />);
    fireEvent.click(
      await screen.findByRole("button", { name: "Edit set Launch" }),
    );
    fireEvent.click(
      await screen.findByRole("button", { name: "Save set changes" }),
    );
    await screen.findByText("Set changed in another tab");
    expect(
      screen.getByRole("button", { name: "Save set changes" }),
    ).toHaveProperty("disabled", true);
    fireEvent.click(screen.getByRole("button", { name: "Reload current set" }));
    await waitFor(() =>
      expect(screen.getByRole("textbox", { name: "Set name" })).toHaveProperty(
        "value",
        "Other editor",
      ),
    );
    fireEvent.click(screen.getByRole("button", { name: "Save set changes" }));
    await waitFor(() =>
      expect(request).toHaveBeenCalledWith(
        expect.stringContaining("/sets/set-a"),
        expect.objectContaining({
          method: "PATCH",
          body: expect.stringContaining('"expectedVersion":5'),
        }),
      ),
    );
  });
  it.each(["media", "sets"])(
    "retains loaded %s and retries the same failed cursor",
    async (kind) => {
      const base = request.getMockImplementation();
      if (!base) throw Error("Missing test transport");
      let failed = false;
      request.mockImplementation((path, init) => {
        if (
          path.includes(`/creative/${kind}?`) &&
          path.includes("cursor=") &&
          !failed
        ) {
          failed = true;
          return Promise.reject(Error("Page temporarily unavailable"));
        }
        return base(path, init);
      });
      render(<Studio path="/studio/library" notify={vi.fn()} />);
      fireEvent.click(
        await screen.findByRole("button", { name: `Load more ${kind}` }),
      );
      await screen.findByText("Page temporarily unavailable");
      expect(
        screen.getByRole("button", { name: "Edit set Launch" }),
      ).toBeTruthy();
      fireEvent.click(screen.getByRole("button", { name: `Retry ${kind}` }));
      await waitFor(() =>
        expect(screen.queryByText("Page temporarily unavailable")).toBeNull(),
      );
      const pages = request.mock.calls.filter(
        ([path]) =>
          path.includes(`/creative/${kind}?`) && path.includes("cursor="),
      );
      expect(pages).toHaveLength(2);
      expect(pages[0][0]).toBe(pages[1][0]);
      expect(
        screen.getAllByRole("button", { name: "Edit set Launch" }),
      ).toHaveLength(1);
    },
  );
  it.each(["workspace", "session"])(
    "ignores a pending set read after changing %s",
    async (kind) => {
      const base = request.getMockImplementation();
      if (!base) throw Error("Missing test transport");
      let resolve!: (result: unknown) => void;
      const pending = new Promise<unknown>((done) => {
        resolve = done;
      });
      request.mockImplementation((path, init) =>
        path.endsWith("/sets/set-a") ? pending : base(path, init),
      );
      const view = render(<Studio path="/studio/library" notify={vi.fn()} />);
      fireEvent.click(
        await screen.findByRole("button", { name: "Edit set Launch" }),
      );
      await screen.findByText("Loading saved set…");
      if (kind === "session") authState.sessionId = "new-session";
      else
        identityWorkspace.snapshot = {
          ...identityWorkspace.snapshot,
          generation: 2,
          selectedWorkspace: { id: "workspace-2", name: "Other workspace" },
        };
      view.rerender(<Studio path="/studio/library" notify={vi.fn()} />);
      await act(async () => {
        resolve({ set: { ...saved, name: "Late private result" } });
      });
      expect(
        screen.queryByRole("dialog", { name: "Edit media set" }),
      ).toBeNull();
      expect(screen.queryByDisplayValue("Late private result")).toBeNull();
    },
  );
  it.each(["workspace", "session"])(
    "ignores a pending save after changing %s",
    async (kind) => {
      const base = request.getMockImplementation();
      if (!base) throw Error("Missing test transport");
      let resolve!: (result: unknown) => void;
      const pending = new Promise<unknown>((done) => {
        resolve = done;
      });
      request.mockImplementation((path, init) =>
        init?.method === "PATCH" ? pending : base(path, init),
      );
      const view = render(<Studio path="/studio/library" notify={vi.fn()} />);
      fireEvent.click(
        await screen.findByRole("button", { name: "Edit set Launch" }),
      );
      fireEvent.click(
        await screen.findByRole("button", { name: "Save set changes" }),
      );
      expect(
        screen.getByRole("button", { name: "Save set changes" }),
      ).toHaveProperty("disabled", true);
      if (kind === "session") authState.sessionId = "new-session";
      else
        identityWorkspace.snapshot = {
          ...identityWorkspace.snapshot,
          generation: 2,
          selectedWorkspace: { id: "workspace-2", name: "Other workspace" },
        };
      view.rerender(<Studio path="/studio/library" notify={vi.fn()} />);
      await screen.findByRole("button", { name: "Edit set Launch" });
      const count = request.mock.calls.length;
      await act(async () => {
        resolve({ set: saved });
      });
      expect(request.mock.calls).toHaveLength(count);
      expect(
        screen.queryByRole("dialog", { name: "Edit media set" }),
      ).toBeNull();
    },
  );
  it("keeps membership denial explicit and requires authoritative recovery", async () => {
    const base = request.getMockImplementation();
    if (!base) throw Error("Missing test transport");
    request.mockImplementation((path, init) =>
      init?.method === "PATCH"
        ? Promise.reject(
            Object.assign(Error("Workspace membership is required"), {
              status: 403,
            }),
          )
        : base(path, init),
    );
    render(<Studio path="/studio/library" notify={vi.fn()} />);
    fireEvent.click(
      await screen.findByRole("button", { name: "Edit set Launch" }),
    );
    fireEvent.click(
      await screen.findByRole("button", { name: "Save set changes" }),
    );
    await screen.findByText("Workspace membership is required");
    expect(
      screen.getByRole("button", { name: "Save set changes" }),
    ).toHaveProperty("disabled", true);
    expect(
      screen.queryByRole("button", { name: "Confirm archive set" }),
    ).toBeNull();
  });
  it("retries an unavailable exact set read without offering mutation controls", async () => {
    const base = request.getMockImplementation();
    if (!base) throw Error("Missing test transport");
    let failed = false;
    request.mockImplementation((path, init) => {
      if (path.endsWith("/sets/set-a") && !failed) {
        failed = true;
        return Promise.reject(Error("Saved set read unavailable"));
      }
      return base(path, init);
    });
    render(<Studio path="/studio/library" notify={vi.fn()} />);
    fireEvent.click(
      await screen.findByRole("button", { name: "Edit set Launch" }),
    );
    await screen.findByText("Saved set read unavailable");
    expect(
      screen.queryByRole("button", { name: "Save set changes" }),
    ).toBeNull();
    fireEvent.click(screen.getByRole("button", { name: "Reload current set" }));
    await screen.findByRole("textbox", { name: "Set name" });
    expect(
      request.mock.calls.filter(([path]) => path.endsWith("/sets/set-a")),
    ).toHaveLength(2);
  });
  it("caps a new set at 100 exact selections across media pages", async () => {
    const base = request.getMockImplementation();
    if (!base) throw Error("Missing test transport");
    request.mockImplementation((path, init) => {
      if (path.includes("/media?"))
        return Promise.resolve({
          media: path.includes("cursor=")
            ? [image("bulk-100", 8)]
            : Array.from({ length: 100 }, (_, index) =>
                image(`bulk-${index}`, 4),
              ),
          nextCursor: path.includes("cursor=") ? null : "bulk-page",
        });
      return base(path, init);
    });
    render(<Studio path="/studio/library" notify={vi.fn()} />);
    fireEvent.click(await screen.findByRole("button", { name: "New set" }));
    const dialog = within(
      screen.getByRole("dialog", { name: "New media set" }),
    );
    for (const checkbox of dialog.getAllByRole("checkbox"))
      fireEvent.click(checkbox);
    fireEvent.click(
      dialog.getByRole("button", { name: "Load more available media" }),
    );
    const extra = await dialog.findByRole("checkbox", {
      name: "Media bulk-100",
    });
    expect(extra).toHaveProperty("disabled", true);
    expect(dialog.getByText(/100 of 100 media selected/)).toBeTruthy();
    fireEvent.change(dialog.getByRole("textbox", { name: "Set name" }), {
      target: { value: "Large set" },
    });
    fireEvent.click(dialog.getByRole("button", { name: "Create set" }));
    await waitFor(() =>
      expect(
        request.mock.calls.some(([, init]) => init?.method === "POST"),
      ).toBe(true),
    );
    const body = JSON.parse(
      String(
        request.mock.calls.find(([, init]) => init?.method === "POST")?.[1]
          ?.body,
      ),
    );
    expect(body.members).toHaveLength(100);
    expect(body.members[0]).toEqual({
      mediaId: "bulk-0",
      mediaVersion: 4,
      position: 0,
    });
  });
  it.each(["new", "edit"])(
    "shows failed media paging and retry inside the %s set dialog",
    async (mode) => {
      const base = request.getMockImplementation();
      if (!base) throw Error("Missing test transport");
      let failed = false;
      request.mockImplementation((path, init) => {
        if (path.includes("/media?") && path.includes("cursor=") && !failed) {
          failed = true;
          return Promise.reject(Error("Picker page unavailable"));
        }
        return base(path, init);
      });
      render(<Studio path="/studio/library" notify={vi.fn()} />);
      fireEvent.click(
        await screen.findByRole("button", {
          name: mode === "new" ? "New set" : "Edit set Launch",
        }),
      );
      const dialog = within(
        screen.getByRole("dialog", {
          name: mode === "new" ? "New media set" : "Edit media set",
        }),
      );
      if (mode === "new")
        fireEvent.click(dialog.getByRole("checkbox", { name: "Media one" }));
      else await dialog.findByRole("textbox", { name: "Set name" });
      fireEvent.click(
        await dialog.findByRole("button", {
          name: "Load more available media",
        }),
      );
      await dialog.findByText("Picker page unavailable");
      fireEvent.click(
        dialog.getByRole("button", { name: "Retry available media" }),
      );
      if (mode === "new") {
        await dialog.findByRole("checkbox", { name: "Media older-image" });
        expect(
          dialog.getByRole("checkbox", { name: "Media one" }),
        ).toHaveProperty("checked", true);
        expect(
          dialog.queryByRole("checkbox", { name: "Media video" }),
        ).toBeNull();
      } else {
        await dialog.findByRole("button", {
          name: "Add older-image version 7",
        });
        expect(dialog.getByText("Media one · version 2")).toBeTruthy();
        expect(dialog.queryByRole("button", { name: /Add video/ })).toBeNull();
      }
    },
  );
  it.each(["new", "edit"])(
    "ignores a late modal media page after a session change in %s picker",
    async (mode) => {
      const base = request.getMockImplementation();
      if (!base) throw Error("Missing test transport");
      let resolve!: (result: unknown) => void;
      request.mockImplementation((path, init) =>
        path.includes("/media?") && path.includes("cursor=")
          ? new Promise((done) => {
              resolve = done;
            })
          : base(path, init),
      );
      const view = render(<Studio path="/studio/library" notify={vi.fn()} />);
      fireEvent.click(
        await screen.findByRole("button", {
          name: mode === "new" ? "New set" : "Edit set Launch",
        }),
      );
      const dialog = within(
        screen.getByRole("dialog", {
          name: mode === "new" ? "New media set" : "Edit media set",
        }),
      );
      fireEvent.click(
        await dialog.findByRole("button", {
          name: "Load more available media",
        }),
      );
      await waitFor(() => expect(resolve).toBeTruthy());
      authState.sessionId = "replacement-session";
      view.rerender(<Studio path="/studio/library" notify={vi.fn()} />);
      await act(async () =>
        resolve({ media: [image("late-private-file", 7)], nextCursor: null }),
      );
      expect(screen.queryByRole("dialog")).toBeNull();
      expect(screen.queryByText(/late-private-file/)).toBeNull();
    },
  );
  it("prevents upload refresh from overlapping either set picker", async () => {
    let finish!: () => void;
    vi.mocked(uploadCreativeMedia).mockReset();
    vi.mocked(uploadCreativeMedia).mockImplementation(
      () =>
        new Promise((resolve) => {
          finish = () => resolve({} as never);
        }),
    );
    render(<Studio path="/studio/library" notify={vi.fn()} />);
    await screen.findByRole("button", { name: "Edit set Launch" });
    fireEvent.click(
      screen.getByRole("button", { name: "Test upload library file" }),
    );
    expect(screen.getByRole("button", { name: "New set" })).toHaveProperty(
      "disabled",
      true,
    );
    expect(
      screen.getByRole("button", { name: "Edit set Launch" }),
    ).toHaveProperty("disabled", true);
    await act(async () => finish());
    await waitFor(() =>
      expect(screen.getByRole("button", { name: "New set" })).toHaveProperty(
        "disabled",
        false,
      ),
    );
    fireEvent.click(screen.getByRole("button", { name: "New set" }));
    fireEvent.click(
      screen.getByRole("button", { name: "Test upload library file" }),
    );
    expect(uploadCreativeMedia).toHaveBeenCalledTimes(1);
    expect(screen.getByRole("button", { name: "Refresh" })).toHaveProperty(
      "disabled",
      true,
    );
  });

  it("refuses a newly added member that is missing from the available media snapshot", async () => {
    const api = {
      request: async <T,>(path: string, init?: RequestInit): Promise<T> =>
        (await request(path, init)) as T,
    };
    const props = {
      api,
      setId: saved.id,
      media: [image("three")] as never[],
      onClose: vi.fn(),
      onSaved: vi.fn(),
      mediaCursor: null,
      mediaLoading: false,
      mediaError: "",
      loadMoreMedia: vi.fn(),
    };
    const view = render(<MediaSetEditor {...props} />);
    fireEvent.click(
      await screen.findByRole("button", { name: "Add three version 1" }),
    );
    view.rerender(<MediaSetEditor {...props} media={[]} />);
    fireEvent.click(screen.getByRole("button", { name: "Save set changes" }));
    await screen.findByText(/Selected media is no longer available/);
    expect(
      request.mock.calls.some(([, init]) => init?.method === "PATCH"),
    ).toBe(false);
  });
  it("locks a creation intent during saving and retries its exact UUID/body after uncertainty and modal reopening", async () => {
    const base = request.getMockImplementation();
    if (!base) throw Error("Missing transport");
    let finish!: (value: unknown) => void;
    let attempts = 0;
    request.mockImplementation((path, init) => {
      if (path.endsWith("/sets") && init?.method === "POST") {
        if (++attempts === 1)
          return new Promise((_resolve, reject) => {
            finish = () => reject(Error("Creation response lost"));
          });
        return Promise.resolve({ set: saved });
      }
      return base(path, init);
    });
    render(<Studio path="/studio/library" notify={vi.fn()} />);
    fireEvent.click(await screen.findByRole("button", { name: "New set" }));
    const dialog = within(
      screen.getByRole("dialog", { name: "New media set" }),
    );
    fireEvent.change(dialog.getByRole("textbox", { name: "Set name" }), {
      target: { value: "Exact intent" },
    });
    fireEvent.click(dialog.getByRole("checkbox", { name: "Media one" }));
    fireEvent.click(dialog.getByRole("button", { name: "Create set" }));
    await waitFor(() => expect(finish).toBeTruthy());
    const form = dialog
      .getByRole("textbox", { name: "Set name" })
      .closest("form");
    if (!form) throw Error("Missing creation form");
    fireEvent.submit(form);
    expect(
      request.mock.calls.filter(
        ([path, init]) => path.endsWith("/sets") && init?.method === "POST",
      ),
    ).toHaveLength(1);
    fireEvent.change(dialog.getByRole("textbox", { name: "Set name" }), {
      target: { value: "Changed while saving" },
    });
    expect(dialog.getByRole("textbox", { name: "Set name" })).toHaveProperty(
      "value",
      "Exact intent",
    );
    expect(dialog.getByRole("textbox", { name: "Set name" })).toHaveProperty(
      "disabled",
      true,
    );
    fireEvent.click(dialog.getByRole("button", { name: "Close detail" }));
    expect(screen.getByRole("dialog")).toBeTruthy();
    await act(async () => finish(undefined));
    await dialog.findByText("Creation response lost");
    expect(dialog.getByRole("textbox", { name: "Set name" })).toHaveProperty(
      "disabled",
      true,
    );
    fireEvent.click(dialog.getByRole("button", { name: "Close detail" }));
    expect(screen.queryByRole("dialog")).toBeNull();
    fireEvent.click(screen.getByRole("button", { name: "Resume set request" }));
    fireEvent.click(
      screen.getByRole("button", { name: "Retry exact creation" }),
    );
    await waitFor(() => expect(screen.queryByRole("dialog")).toBeNull());
    const writes = request.mock.calls.filter(
      ([path, init]) => path.endsWith("/sets") && init?.method === "POST",
    );
    expect(writes).toHaveLength(2);
    expect(writes[1][0]).toBe(writes[0][0]);
    expect(writes[1][1]?.body).toBe(writes[0][1]?.body);
    expect(writes[1][1]?.headers).toEqual(writes[0][1]?.headers);
    expect(new Headers(writes[0][1]?.headers).get("Idempotency-Key")).toMatch(
      /^[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i,
    );
  });
  it("checks current sets without writing after a 5xx and requires explicit fresh intent after conflict", async () => {
    const base = request.getMockImplementation();
    if (!base) throw Error("Missing transport");
    let attempts = 0;
    request.mockImplementation((path, init) =>
      path.endsWith("/sets") && init?.method === "POST"
        ? Promise.reject(
            Object.assign(
              Error(
                ++attempts === 1
                  ? "Creation unavailable"
                  : "Creation intent changed",
              ),
              { status: attempts === 1 ? 503 : 409 },
            ),
          )
        : base(path, init),
    );
    render(<Studio path="/studio/library" notify={vi.fn()} />);
    fireEvent.click(await screen.findByRole("button", { name: "New set" }));
    fireEvent.change(screen.getByRole("textbox", { name: "Set name" }), {
      target: { value: "Retained name" },
    });
    fireEvent.click(screen.getByRole("checkbox", { name: "Media one" }));
    fireEvent.click(screen.getByRole("button", { name: "Create set" }));
    await screen.findByText("Creation unavailable");
    const writes = () =>
      request.mock.calls.filter(
        ([path, init]) => path.endsWith("/sets") && init?.method === "POST",
      );
    const before = request.mock.calls.length;
    fireEvent.click(screen.getByRole("button", { name: "Check current sets" }));
    await screen.findByRole("region", { name: "Current saved sets" });
    await waitFor(() =>
      expect(request.mock.calls.length).toBeGreaterThan(before),
    );
    expect(writes()).toHaveLength(1);
    fireEvent.click(
      screen.getByRole("button", { name: "Retry exact creation" }),
    );
    await screen.findByText("Creation intent changed");
    expect(writes()).toHaveLength(2);
    expect(writes()[1][1]?.body).toBe(writes()[0][1]?.body);
    expect(writes()[1][1]?.headers).toEqual(writes()[0][1]?.headers);
    expect(
      screen.queryByRole("button", { name: "Retry exact creation" }),
    ).toBeNull();
    expect(screen.getByRole("textbox", { name: "Set name" })).toHaveProperty(
      "disabled",
      true,
    );
    fireEvent.click(
      screen.getByRole("button", { name: "Reload choices and start again" }),
    );
    await waitFor(() =>
      expect(screen.getByRole("button", { name: "Create set" })).toHaveProperty(
        "disabled",
        false,
      ),
    );
    expect(screen.getByDisplayValue("Retained name")).toBeTruthy();
    expect(screen.getByRole("checkbox", { name: "Media one" })).toHaveProperty(
      "checked",
      false,
    );
    fireEvent.click(screen.getByRole("button", { name: "Create set" }));
    await waitFor(() => expect(writes()).toHaveLength(3));
    expect(
      new Headers(writes()[2][1]?.headers).get("Idempotency-Key"),
    ).not.toBe(new Headers(writes()[0][1]?.headers).get("Idempotency-Key"));
  });
  it.each(["session", "workspace", "actor"])(
    "clears uncertain creation intent and ignores held results after %s changes",
    async (scope) => {
      const base = request.getMockImplementation();
      if (!base) throw Error("Missing transport");
      let finish!: (value: unknown) => void;
      request.mockImplementation((path, init) =>
        path.endsWith("/sets") && init?.method === "POST"
          ? new Promise((resolve) => {
              finish = resolve;
            })
          : base(path, init),
      );
      const view = render(<Studio path="/studio/library" notify={vi.fn()} />);
      fireEvent.click(await screen.findByRole("button", { name: "New set" }));
      fireEvent.change(screen.getByRole("textbox", { name: "Set name" }), {
        target: { value: "Previous private intent" },
      });
      fireEvent.click(screen.getByRole("button", { name: "Create set" }));
      await waitFor(() => expect(finish).toBeTruthy());
      if (scope === "session") authState.sessionId = "replacement-session";
      else
        identityWorkspace.snapshot = {
          ...identityWorkspace.snapshot,
          generation: 2,
          ...(scope === "actor"
            ? { actor: { id: "actor-other" } }
            : { selectedWorkspace: { id: "workspace-other", name: "Other" } }),
        };
      view.rerender(<Studio path="/studio/library" notify={vi.fn()} />);
      await act(async () => finish({ set: saved }));
      expect(screen.queryByRole("dialog")).toBeNull();
      expect(
        screen.queryByRole("button", { name: "Resume set request" }),
      ).toBeNull();
      fireEvent.click(await screen.findByRole("button", { name: "New set" }));
      expect(screen.getByRole("textbox", { name: "Set name" })).toHaveProperty(
        "value",
        "",
      );
    },
  );
  it.each(["success", "failure"])(
    "serializes Library uploads through a %s list reload before releasing controls",
    async (outcome) => {
      const base = request.getMockImplementation();
      if (!base) throw Error("Missing transport");
      let mediaReads = 0;
      let finishReload!: (value: unknown) => void;
      let failReload!: (cause: unknown) => void;
      request.mockImplementation((path, init) =>
        path.includes("/media?") && ++mediaReads > 1
          ? new Promise((resolve, reject) => {
              finishReload = resolve;
              failReload = reject;
            })
          : base(path, init),
      );
      let finishUpload!: () => void;
      vi.mocked(uploadCreativeMedia).mockReset();
      vi.mocked(uploadCreativeMedia).mockImplementation(
        () =>
          new Promise((resolve) => {
            finishUpload = () => resolve({} as never);
          }),
      );
      render(<Studio path="/studio/library" notify={vi.fn()} />);
      await screen.findByRole("button", { name: "Edit set Launch" });
      const upload = libraryUpload.onFiles;
      if (!upload) throw Error("Missing upload callback");
      const file = new File(["image"], "batch.png", { type: "image/png" });
      act(() => {
        upload([file]);
        upload([file]);
      });
      expect(uploadCreativeMedia).toHaveBeenCalledTimes(1);
      await act(async () => finishUpload());
      await waitFor(() => expect(finishReload).toBeTruthy());
      expect(screen.getByRole("button", { name: "New set" })).toHaveProperty(
        "disabled",
        true,
      );
      act(() => {
        upload([file]);
      });
      expect(uploadCreativeMedia).toHaveBeenCalledTimes(1);
      expect(
        screen
          .getByRole("button", { name: "Test upload library file" })
          .matches(":disabled"),
      ).toBe(true);
      await act(async () => {
        if (outcome === "success")
          finishReload({ media: [image("reloaded")], nextCursor: null });
        else failReload(Error("Reload temporarily unavailable"));
      });
      await waitFor(() =>
        expect(
          screen
            .getByRole("button", { name: "Test upload library file" })
            .matches(":disabled"),
        ).toBe(false),
      );
      if (outcome === "success")
        expect(screen.getByRole("button", { name: "New set" })).toHaveProperty(
          "disabled",
          false,
        );
      else
        expect(
          screen.getByRole("button", { name: "Retry media" }),
        ).toBeTruthy();
    },
  );
});

describe("retained persona draft lifecycle", () => {
  afterEach(cleanup);
  beforeEach(() => {
    Object.assign(authState, {
      isLoaded: true,
      isSignedIn: true,
      sessionId: "persona-session",
    });
    identityWorkspace.snapshot = {
      ...identityWorkspace.snapshot,
      status: "ready",
      actor: { id: "actor-1" },
      selectedWorkspace: { id: "workspace-1", name: "Workspace" },
      generation: 1,
    };
    request.mockReset();
    request.mockImplementation(async (path) => {
      if (path.includes("/personas?"))
        return {
          personas: [
            {
              id: "persona-1",
              name: "Maya",
              version: 2,
              attributes: {
                age: 28,
                gender: "Woman",
                details: "Saved profile",
              },
              baseMediaId: null,
              baseMediaVersion: null,
              baseReviewedAt: null,
              trainingStatus: "draft",
            },
          ],
          training: { available: false, reason: "Training is gated." },
        };
      if (path.includes("/media?")) return { media: [], nextCursor: null };
      if (path.includes("/creatives?"))
        return { creatives: [], nextCursor: null };
      if (path.endsWith("/personas/persona-1"))
        return {
          persona: {
            id: "persona-1",
            name: "Maya",
            version: 2,
            attributes: { age: 28, gender: "Woman", details: "Saved profile" },
            baseMediaId: null,
            baseMediaVersion: null,
            baseReviewedAt: null,
            trainingStatus: "draft",
          },
        };
      throw Error(path);
    });
  });
  it("opens a saved persona for versioned editing", async () => {
    render(<Studio path="/studio/influencers" notify={vi.fn()} />);
    fireEvent.click(
      await screen.findByRole("button", { name: "Open persona Maya" }),
    );
    expect(
      await screen.findByRole("textbox", { name: "Persona name" }),
    ).toHaveProperty("value", "Maya");
    expect(
      screen.getByRole("button", { name: "Save profile changes" }),
    ).toBeTruthy();
    expect(
      screen.getByRole("button", { name: "Archive persona" }),
    ).toBeTruthy();
  });
});

describe("ordinary saved variant input resumption", () => {
  afterEach(cleanup);
  it("inspects persisted exact ordered source references and exposes an explicit resume action after reload", async () => {
    request.mockReset();
    const member = "10000000-0000-4000-8000-000000000001";
    request.mockImplementation(async (path) => {
      if (path.includes("/creatives?"))
        return { creatives: [creative], nextCursor: null };
      if (path.endsWith("/creatives/creative-1")) return { creative };
      if (path.endsWith("/creatives/creative-1/variants"))
        return {
          variants: [
            {
              id: "20000000-0000-4000-8000-000000000002",
              creativeId: creative.id,
              lifecycle: "draft",
              input: {
                formatKey: "slideshow",
                modeKey: "slideshow",
                prompt: "Saved captions",
                options: {},
                media: [],
                sets: [
                  {
                    setId: "30000000-0000-4000-8000-000000000003",
                    version: 4,
                    members: [{ assetId: member, version: 7 }],
                  },
                ],
              },
              version: 1,
              createdAt: creative.createdAt,
              script: null,
              annotation: null,
              job: null,
            },
          ],
        };
      if (path.includes("/media?")) return { media: [], nextCursor: null };
      if (path.includes("/sets?")) return { sets: [], nextCursor: null };
      return {};
    });
    render(<Studio path="/studio/library" notify={vi.fn()} />);
    fireEvent.click(await screen.findByText(/Slideshow · Saved draft/));
    expect(await screen.findByText("Saved captions")).toBeTruthy();
    expect(screen.getByText(`Media ${member} · version 7`)).toBeTruthy();
    expect(
      screen.getByRole("button", { name: "Resume selected variant inputs" }),
    ).toBeTruthy();
    expect(request.mock.calls.some(([, init]) => init?.method)).toBe(false);
  });
});

describe("mounted saved input recovery", () => {
  afterEach(cleanup);
  const parentId = "20000000-0000-4000-8000-000000000002",
    siblingId = "20000000-0000-4000-8000-000000000003";
  function fixture() {
    request.mockReset();
    let failRead = false,
      held = false,
      lose = false,
      variantReads = 0;
    let finish!: (value: unknown) => void;
    let heldChild: unknown;
    let postCount = 0;
    let omitChildren = false;
    let unprovenChildren = false;
    const annotation = {
      revisionId: "head-1",
      revision: 1,
      headVersion: 1,
      caption: "Original caption",
      feedback: null,
    };
    const parent = {
      id: parentId,
      parentVariantId: null as string | null,
      creationReceipt: undefined as
        | undefined
        | { creationId: string; requestHash: string },
      creativeId: creative.id,
      lifecycle: "draft",
      input: {
        formatKey: "slideshow",
        modeKey: "slideshow",
        prompt: "Original saved prompt",
        options: {},
        media: [],
        sets: [],
      },
      version: 1,
      createdAt: creative.createdAt,
      script: null,
      annotation,
      job: null,
    };
    const sibling = {
      ...parent,
      id: siblingId,
      input: { ...parent.input, prompt: "Sibling prompt" },
    };
    let variants = [parent, sibling];
    request.mockImplementation(async (path, init) => {
      if (path.includes("/creatives?"))
        return { creatives: [creative], nextCursor: null };
      if (path.endsWith("/creatives/creative-1")) return { creative };
      if (path.endsWith("/creatives/creative-1/variants")) {
        if (init?.method === "POST") {
          const body = JSON.parse(String(init.body));
          const source =
            variants.find((row) => row.id === body.parentVariantId) ?? parent;
          const parsed = createVariantSchema.parse(body);
          const creationReceipt = {
            creationId: body.creationId,
            requestHash: createHash("sha256")
              .update(
                canonicalCreationJson(
                  variantCreationIntent(
                    {
                      actorId: identityWorkspace.snapshot.actor.id,
                      workspaceId:
                        identityWorkspace.snapshot.selectedWorkspace.id,
                    },
                    creative.id,
                    parsed,
                  ),
                ),
              )
              .digest("hex"),
          };
          postCount++;
          const child = {
            ...source,
            id: body.creationId,
            creationReceipt,
            parentVariantId: body.parentVariantId,
            input: body.input,
            annotation: {
              ...annotation,
              revisionId: `child-head-${postCount}`,
              caption: "",
            },
          };
          variants = [child, ...variants];
          if (held) {
            heldChild = child;
            return new Promise((resolve) => {
              finish = resolve;
            });
          }
          if (lose) {
            lose = false;
            throw Error("Child response lost");
          }
          return { variant: child };
        }
        variantReads++;
        if (failRead) throw Error("Variant reload failed");
        return {
          variants: variants
            .filter(
              (value) =>
                !omitChildren ||
                value.id === parentId ||
                value.id === siblingId,
            )
            .map((value) => ({
              ...value,
              creationReceipt: unprovenChildren
                ? undefined
                : value.creationReceipt,
              annotation: { ...value.annotation },
            })),
        };
      }
      if (path.endsWith(`/variants/${parentId}/annotations`)) {
        parent.annotation = {
          ...parent.annotation,
          caption: JSON.parse(String(init?.body)).caption,
          revisionId: "head-2",
          revision: 2,
          headVersion: 2,
        };
        return { annotation: parent.annotation };
      }
      if (path.includes("/media?")) return { media: [], nextCursor: null };
      if (path.includes("/sets?")) return { sets: [], nextCursor: null };
      return {};
    });
    return {
      parent,
      get reads() {
        return variantReads;
      },
      hold() {
        held = true;
      },
      lose() {
        lose = true;
      },
      fail() {
        failRead = true;
      },
      resolve() {
        held = false;
        finish({ variant: heldChild });
      },
      unproveChildren() {
        unprovenChildren = true;
      },
      omitChildren(value: boolean) {
        omitChildren = value;
      },
      get posts() {
        return request.mock.calls.filter(([, init]) => init?.method === "POST");
      },
    };
  }
  async function openDetail() {
    fireEvent.click(await screen.findByText(/Slideshow · Saved draft/));
    await screen.findByRole("heading", { name: "Saved variant inputs" });
    await screen.findByLabelText("Caption");
    const selection = screen.getByLabelText(
      "Saved variant",
    ) as HTMLSelectElement;
    if (selection.value !== parentId)
      fireEvent.change(selection, { target: { value: parentId } });
    await screen.findAllByText("Original saved prompt");
    await screen.findByLabelText("Caption");
  }
  function resume() {
    fireEvent.click(
      screen.getByRole("button", { name: "Resume selected variant inputs" }),
    );
  }
  function save() {
    fireEvent.click(
      screen.getByRole("button", { name: "Save as new variant" }),
    );
  }
  async function siblingThenParent() {
    fireEvent.change(screen.getByLabelText("Saved variant"), {
      target: { value: siblingId },
    });
    await screen.findByText("Sibling prompt");
    fireEvent.change(screen.getByLabelText("Saved variant"), {
      target: { value: parentId },
    });
    await screen.findAllByText("Original saved prompt");
  }
  it.each(["selection", "close"])(
    "does not admit a second held child write after %s changes",
    async (change) => {
      const f = fixture();
      f.hold();
      render(<Studio path="/studio/library" notify={vi.fn()} />);
      await openDetail();
      resume();
      save();
      await waitFor(() => expect(f.posts).toHaveLength(1));
      if (change === "selection") await siblingThenParent();
      else {
        fireEvent.click(screen.getByRole("button", { name: "Close detail" }));
        await openDetail();
      }
      const reopen = screen.queryByRole("button", {
        name: "Resume selected variant inputs",
      });
      if (reopen) fireEvent.click(reopen);
      const again = screen.queryByRole("button", {
        name: "Save as new variant",
      });
      if (again) fireEvent.click(again);
      expect(f.posts).toHaveLength(1);
      expect(f.reads).toBe(change === "selection" ? 1 : 2);
      await act(async () => f.resolve());
      const reconcile = await screen.findByRole("button", {
        name: "Reload saved variants",
      });
      expect(reconcile).toHaveProperty("disabled", false);
      const heldEditor = screen.queryByRole("button", {
        name: "Save as new variant",
      });
      if (heldEditor) expect(heldEditor).toHaveProperty("disabled", true);
      expect(f.posts).toHaveLength(1);
      fireEvent.click(reconcile);
      await waitFor(() =>
        expect(
          screen.queryByText(/Reload saved variants to reconcile/),
        ).toBeNull(),
      );
    },
  );
  it("keeps uncertain writes blocked when reconciliation fails", async () => {
    const f = fixture();
    f.lose();
    render(<Studio path="/studio/library" notify={vi.fn()} />);
    await openDetail();
    resume();
    save();
    await screen.findByText("Child response lost");
    f.fail();
    fireEvent.click(
      screen.getByRole("button", { name: "Reload saved variants" }),
    );
    await screen.findAllByText("Variant reload failed");
    const reopen = screen.queryByRole("button", {
      name: "Resume selected variant inputs",
    });
    if (reopen) fireEvent.click(reopen);
    const again = screen.queryByRole("button", { name: "Save as new variant" });
    if (again) fireEvent.click(again);
    expect(f.posts).toHaveLength(1);
  });
  it("keeps resumed text when the selected parent's annotation changes", async () => {
    fixture();
    render(<Studio path="/studio/library" notify={vi.fn()} />);
    await openDetail();
    resume();
    fireEvent.change(screen.getByLabelText("Resumed prompt"), {
      target: { value: "Unsaved resumed text" },
    });
    fireEvent.change(screen.getByLabelText("Caption"), {
      target: { value: "New caption" },
    });
    fireEvent.click(
      screen.getByRole("button", {
        name: "Save caption and feedback · revision 1",
      }),
    );
    await screen.findByRole("button", {
      name: "Save caption and feedback · revision 2",
    });
    expect(screen.getByLabelText("Resumed prompt")).toHaveProperty(
      "value",
      "Unsaved resumed text",
    );
  });
  it("keeps an unsaved parent caption after child creation reloads unchanged parent", async () => {
    fixture();
    render(<Studio path="/studio/library" notify={vi.fn()} />);
    await openDetail();
    fireEvent.change(screen.getByLabelText("Caption"), {
      target: { value: "Unsaved caption" },
    });
    resume();
    save();
    await waitFor(() =>
      expect(
        screen.queryByText(/Reload saved variants to reconcile/),
      ).toBeNull(),
    );
    await screen.findByRole("button", {
      name: "Resume selected variant inputs",
    });
    expect(screen.getByLabelText("Saved variant")).toHaveProperty(
      "value",
      parentId,
    );
    expect(screen.getByLabelText("Caption")).toHaveProperty(
      "value",
      "Unsaved caption",
    );
  });
  it("preserves resumed text across sibling selection until explicit cancel", async () => {
    fixture();
    render(<Studio path="/studio/library" notify={vi.fn()} />);
    await openDetail();
    resume();
    fireEvent.change(screen.getByLabelText("Resumed prompt"), {
      target: { value: "Unsaved resumed text" },
    });
    await siblingThenParent();
    const reopen = screen.queryByRole("button", {
      name: "Resume selected variant inputs",
    });
    if (reopen) fireEvent.click(reopen);
    expect(screen.getByLabelText("Resumed prompt")).toHaveProperty(
      "value",
      "Unsaved resumed text",
    );
  });
  it.each(["selection", "close"])(
    "retires an acknowledged edited parent draft while away through %s",
    async (change) => {
      const f = fixture();
      f.hold();
      render(<Studio path="/studio/library" notify={vi.fn()} />);
      await openDetail();
      resume();
      fireEvent.change(screen.getByLabelText("Resumed prompt"), {
        target: { value: "Edited A" },
      });
      save();
      await waitFor(() => expect(f.posts).toHaveLength(1));
      if (change === "selection") {
        fireEvent.change(screen.getByLabelText("Saved variant"), {
          target: { value: siblingId },
        });
        await screen.findByText("Sibling prompt");
      } else
        fireEvent.click(screen.getByRole("button", { name: "Close detail" }));
      await act(async () => f.resolve());
      if (change === "close") await openDetail();
      fireEvent.change(screen.getByLabelText("Saved variant"), {
        target: { value: parentId },
      });
      await screen.findAllByText("Original saved prompt");
      expect(screen.queryByDisplayValue("Edited A")).toBeNull();
      const reload = screen.queryByRole("button", {
        name: "Reload saved variants",
      });
      if (reload) fireEvent.click(reload);
      await screen.findByRole("button", {
        name: "Resume selected variant inputs",
      });
      resume();
      expect(screen.getByLabelText("Resumed prompt")).toHaveProperty(
        "value",
        "Original saved prompt",
      );
      expect(f.posts).toHaveLength(1);
    },
  );
  it.each(["reload", "sibling"])(
    "requires informed outcome review after an unknown committed A save and %s readback",
    async (mode) => {
      const f = fixture();
      f.unproveChildren();
      f.lose();
      render(<Studio path="/studio/library" notify={vi.fn()} />);
      await openDetail();
      resume();
      fireEvent.change(screen.getByLabelText("Resumed prompt"), {
        target: { value: "Edited A" },
      });
      save();
      await screen.findByText("Child response lost");
      if (mode === "reload")
        fireEvent.click(
          screen.getByRole("button", { name: "Reload saved variants" }),
        );
      else {
        fireEvent.change(screen.getByLabelText("Saved variant"), {
          target: { value: siblingId },
        });
        await screen.findByText("Sibling prompt");
        resume();
        save();
      }
      await waitFor(() => expect(f.reads).toBeGreaterThan(1));
      await waitFor(() =>
        expect(screen.queryByText("Loading saved state…")).toBeNull(),
      );
      fireEvent.change(screen.getByLabelText("Saved variant"), {
        target: { value: parentId },
      });
      await screen.findAllByText("Original saved prompt");
      const reopen = screen.queryByRole("button", {
        name: "Resume selected variant inputs",
      });
      if (reopen) fireEvent.click(reopen);
      const retry = screen.queryByRole("button", {
        name: "Save as new variant",
      });
      if (retry) fireEvent.click(retry);
      expect(
        f.posts.filter(
          ([, init]) =>
            JSON.parse(String(init?.body)).parentVariantId === parentId,
        ),
      ).toHaveLength(1);
      expect(screen.getByText(/earlier save outcome is unknown/)).toBeTruthy();
    },
  );
  it("requires explicit informed review for a child lacking verified creation proof", async () => {
    const f = fixture();
    f.unproveChildren();
    f.lose();
    render(<Studio path="/studio/library" notify={vi.fn()} />);
    await openDetail();
    resume();
    fireEvent.change(screen.getByLabelText("Resumed prompt"), {
      target: { value: "Edited A" },
    });
    save();
    await screen.findByText("Child response lost");
    fireEvent.click(
      screen.getByRole("button", { name: "Reload saved variants" }),
    );
    await screen.findByRole("region", { name: "Review earlier save outcome" });
    const match = screen.getByText(
      JSON.parse(String(f.posts[0][1]?.body)).creationId,
    );
    const childOption = Array.from(
      screen
        .getByLabelText("Saved variant", { selector: "select" })
        .querySelectorAll("option"),
    ).find(
      (option) =>
        option.value === JSON.parse(String(f.posts[0][1]?.body)).creationId,
    );
    expect(childOption).toBeDefined();
    expect(match.closest("li")?.textContent).toContain(
      childOption?.textContent?.split(" · ")[0],
    );

    const proceed = screen.getByRole("button", {
      name: "Start a new parent copy after review",
    });
    expect(proceed).toHaveProperty("disabled", true);
    fireEvent.click(
      screen.getByLabelText(
        "I reviewed the saved variants and understand another copy may duplicate an earlier save",
      ),
    );
    fireEvent.click(proceed);
    expect(f.posts).toHaveLength(1);
    expect(screen.queryByDisplayValue("Edited A")).toBeNull();
    resume();
    expect(screen.getByLabelText("Resumed prompt")).toHaveProperty(
      "value",
      "Original saved prompt",
    );
    expect(f.posts).toHaveLength(1);
  });
  it("keeps a missing acknowledged-child warning while permitting an informed new-copy intent, then clears it only when observed", async () => {
    const f = fixture();
    f.omitChildren(true);
    render(<Studio path="/studio/library" notify={vi.fn()} />);
    await openDetail();
    resume();
    fireEvent.change(screen.getByLabelText("Resumed prompt"), {
      target: { value: "Edited A" },
    });
    save();
    await screen.findByRole("region", { name: "Review earlier save outcome" });
    expect(screen.queryByDisplayValue("Edited A")).toBeNull();
    fireEvent.click(
      screen.getByLabelText(
        "I reviewed the saved variants and understand another copy may duplicate an earlier save",
      ),
    );
    fireEvent.click(
      screen.getByRole("button", {
        name: "Start a new parent copy after review",
      }),
    );
    await screen.findByText(
      new RegExp(
        `Saved child ${JSON.parse(String(f.posts[0][1]?.body)).creationId} is still absent`,
      ),
    );
    expect(
      screen.getByRole("button", { name: "Resume selected variant inputs" }),
    ).toBeTruthy();
    expect(f.posts).toHaveLength(1);
    f.omitChildren(false);
    fireEvent.click(
      screen.getByRole("button", { name: "Reload saved variants" }),
    );
    await waitFor(() =>
      expect(
        screen.queryByText(
          new RegExp(
            `Saved child ${JSON.parse(String(f.posts[0][1]?.body)).creationId} is still absent`,
          ),
        ),
      ).toBeNull(),
    );
    expect(f.posts).toHaveLength(1);
  });
  it("reconciles a committed lost response after a full Studio remount by exact receipt", async () => {
    const f = fixture();
    f.lose();
    const view = render(<Studio path="/studio/library" notify={vi.fn()} />);
    await openDetail();
    resume();
    fireEvent.change(screen.getByLabelText("Resumed prompt"), {
      target: { value: "Private edited child" },
    });
    save();
    await screen.findByText("Child response lost");
    const command = JSON.parse(String(f.posts[0][1]?.body));
    view.unmount();
    render(<Studio path="/studio/library" notify={vi.fn()} />);
    await openDetail();
    await screen.findByRole("button", {
      name: "Resume selected variant inputs",
    });
    expect(f.posts).toHaveLength(1);
    expect(screen.queryByText(/Earlier child save/)).toBeNull();
    expect(
      Array.from(
        screen.getByLabelText("Saved variant").querySelectorAll("option"),
      ).some((option) => option.value === command.creationId),
    ).toBe(true);
    expect(JSON.stringify({ ...sessionStorage })).not.toContain(
      command.creationId,
    );
  });
  it("keeps a reload marker blocked while the original response is held and authoritative reads omit the child", async () => {
    const f = fixture();
    f.hold();
    f.omitChildren(true);
    const view = render(<Studio path="/studio/library" notify={vi.fn()} />);
    await openDetail();
    resume();
    save();
    await waitFor(() => expect(f.posts).toHaveLength(1));
    view.unmount();
    render(<Studio path="/studio/library" notify={vi.fn()} />);
    await openDetail();
    await screen.findByText(/Earlier child save/);
    expect(
      screen.queryByRole("button", { name: "Resume selected variant inputs" }),
    ).toBeNull();
    expect(f.posts).toHaveLength(1);
    await act(async () => f.resolve());
    expect(screen.getByText(/Earlier child save/)).toBeTruthy();
    f.omitChildren(false);
    fireEvent.click(
      screen.getByRole("button", { name: "Reload saved variants" }),
    );
    await screen.findByRole("button", {
      name: "Resume selected variant inputs",
    });
    expect(f.posts).toHaveLength(1);
  });
  it("does not reconcile a reloaded UUID or content match without its exact server receipt", async () => {
    const f = fixture();
    f.lose();
    f.unproveChildren();
    const view = render(<Studio path="/studio/library" notify={vi.fn()} />);
    await openDetail();
    resume();
    save();
    await screen.findByText("Child response lost");
    view.unmount();
    render(<Studio path="/studio/library" notify={vi.fn()} />);
    await openDetail();
    await screen.findByText(/Earlier child save/);
    expect(f.posts).toHaveLength(1);
    expect(
      screen.queryByRole("button", { name: "Resume selected variant inputs" }),
    ).toBeNull();
  });
  it("allows reviewed separate-copy recovery when earlier text cannot be reconstructed", async () => {
    const f = fixture();
    f.lose();
    f.omitChildren(true);
    const view = render(<Studio path="/studio/library" notify={vi.fn()} />);
    await openDetail();
    resume();
    fireEvent.change(screen.getByLabelText("Resumed prompt"), {
      target: { value: "Text that cannot be recalled" },
    });
    save();
    await screen.findByText("Child response lost");
    view.unmount();
    render(<Studio path="/studio/library" notify={vi.fn()} />);
    await openDetail();
    await screen.findByText(/Earlier child save/);
    fireEvent.click(
      screen.getByRole("button", { name: "Reload saved variants" }),
    );
    await waitFor(() => expect(f.reads).toBeGreaterThan(2));
    fireEvent.click(
      screen.getByRole("button", { name: "Reconstruct earlier save" }),
    );
    fireEvent.change(screen.getByLabelText("Resumed prompt"), {
      target: { value: "Different reconstructed text" },
    });
    fireEvent.click(
      screen.getByRole("button", { name: "Retry reconstructed save" }),
    );
    await screen.findByText(/These inputs differ from the earlier save/);
    fireEvent.click(screen.getByRole("button", { name: "Cancel resume" }));
    const checked = await screen.findByRole("checkbox", {
      name: /reviewed the saved variants/i,
    });
    fireEvent.click(checked);
    fireEvent.click(
      screen.getByRole("button", {
        name: "Start a new parent copy after review",
      }),
    );
    await screen.findByRole("button", {
      name: "Resume selected variant inputs",
    });
    expect(f.posts).toHaveLength(1);
  });
  it("allows explicit reviewed recovery from a malformed marker after a fresh read", async () => {
    const f = fixture();
    const key = `creative.saved-child.v1:${JSON.stringify([identityWorkspace.snapshot.selectedWorkspace.id, identityWorkspace.snapshot.actor.id, creative.id, parentId])}`;
    sessionStorage.setItem(key, '{"creationId":"broken"}');
    render(<Studio path="/studio/library" notify={vi.fn()} />);
    await openDetail();
    await screen.findByText(/Earlier save recovery data is invalid/);
    fireEvent.click(
      screen.getByRole("button", { name: "Reload saved variants" }),
    );
    await waitFor(() => expect(f.reads).toBeGreaterThan(1));
    const checked = await screen.findByRole("checkbox", {
      name: /reviewed the saved variants/i,
    });
    fireEvent.click(checked);
    fireEvent.click(
      screen.getByRole("button", {
        name: "Start a new parent copy after review",
      }),
    );
    await screen.findByRole("button", {
      name: "Resume selected variant inputs",
    });
    expect(sessionStorage.getItem(key)).toBeNull();
    expect(f.posts).toHaveLength(0);
  });
  it("invalidates the earlier reviewed absence when an exact retry loses its response", async () => {
    const f = fixture();
    f.lose();
    f.omitChildren(true);
    render(<Studio path="/studio/library" notify={vi.fn()} />);
    await openDetail();
    resume();
    save();
    await screen.findByText("Child response lost");
    fireEvent.click(
      screen.getByRole("button", { name: "Reload saved variants" }),
    );
    const checked = await screen.findByRole("checkbox", {
      name: /reviewed the saved variants/i,
    });
    fireEvent.click(checked);
    expect(
      screen.getByRole("button", {
        name: "Start a new parent copy after review",
      }),
    ).toHaveProperty("disabled", false);
    f.lose();
    fireEvent.click(screen.getByRole("button", { name: "Retry earlier save" }));
    await waitFor(() => expect(f.posts).toHaveLength(2));
    await screen.findByText("Child response lost");
    const stale = screen.queryByRole("button", {
      name: "Start a new parent copy after review",
    });
    if (stale) expect(stale).toHaveProperty("disabled", true);
    expect(
      screen.queryByRole("button", { name: "Resume selected variant inputs" }),
    ).toBeNull();
    expect(f.posts[0][1]?.body).toBe(f.posts[1][1]?.body);
  });
  it("keeps reconstructed edits explicit when readback finds the original child", async () => {
    const f = fixture();
    f.lose();
    f.omitChildren(true);
    const view = render(<Studio path="/studio/library" notify={vi.fn()} />);
    await openDetail();
    resume();
    fireEvent.change(screen.getByLabelText("Resumed prompt"), {
      target: { value: "Earlier child prompt" },
    });
    save();
    await screen.findByText("Child response lost");
    view.unmount();
    render(<Studio path="/studio/library" notify={vi.fn()} />);
    await openDetail();
    await screen.findByText(/Earlier child save/);
    fireEvent.click(
      screen.getByRole("button", { name: "Reconstruct earlier save" }),
    );
    fireEvent.change(screen.getByLabelText("Resumed prompt"), {
      target: { value: "Earlier child prompt" },
    });
    f.omitChildren(false);
    fireEvent.click(
      screen.getByRole("button", { name: "Reload saved variants" }),
    );
    await waitFor(() =>
      expect(screen.queryByText(/Earlier child save/)).toBeNull(),
    );
    expect(screen.getByLabelText("Resumed prompt")).toHaveProperty(
      "value",
      "Earlier child prompt",
    );
    expect(
      screen.queryByRole("button", { name: "Save as new variant" }),
    ).toBeNull();
    expect(f.posts).toHaveLength(1);
  });

  it("does not clear a replacement marker using an earlier reviewed read", async () => {
    const f = fixture();
    const key = `creative.saved-child.v1:${JSON.stringify([identityWorkspace.snapshot.selectedWorkspace.id, identityWorkspace.snapshot.actor.id, creative.id, parentId])}`;
    sessionStorage.setItem(key, '{"creationId":"first-invalid"}');
    render(<Studio path="/studio/library" notify={vi.fn()} />);
    await openDetail();
    await screen.findByText(/Earlier save recovery data is invalid/);
    fireEvent.click(
      screen.getByRole("button", { name: "Reload saved variants" }),
    );
    const consent = await screen.findByRole("checkbox", {
      name: /reviewed the saved variants/i,
    });
    fireEvent.click(consent);
    const replacement = '{"creationId":"replacement-invalid"}';
    sessionStorage.setItem(key, replacement);
    fireEvent.click(
      screen.getByRole("button", {
        name: "Start a new parent copy after review",
      }),
    );
    await screen.findByText(/Recovery data changed/);
    expect(sessionStorage.getItem(key)).toBe(replacement);
    expect(
      screen.queryByRole("button", { name: "Resume selected variant inputs" }),
    ).toBeNull();
    expect(f.posts).toHaveLength(0);
    fireEvent.click(
      screen.getByRole("button", { name: "Reload saved variants" }),
    );
    const fresh = await screen.findByRole("checkbox", {
      name: /reviewed the saved variants/i,
    });
    expect(fresh).toHaveProperty("checked", false);
    fireEvent.click(fresh);
    fireEvent.click(
      screen.getByRole("button", {
        name: "Start a new parent copy after review",
      }),
    );
    await screen.findByRole("button", {
      name: "Resume selected variant inputs",
    });
    expect(sessionStorage.getItem(key)).toBeNull();
  });
  it.each(["getItem", "removeItem"] as const)(
    "retains recovery and active inputs when reviewed marker %s fails",
    async (operation) => {
      const f = fixture();
      const key = `creative.saved-child.v1:${JSON.stringify([identityWorkspace.snapshot.selectedWorkspace.id, identityWorkspace.snapshot.actor.id, creative.id, parentId])}`;
      const marker = '{"creationId":"invalid"}';
      sessionStorage.setItem(key, marker);
      render(<Studio path="/studio/library" notify={vi.fn()} />);
      await openDetail();
      await screen.findByText(/Earlier save recovery data is invalid/);
      fireEvent.click(
        screen.getByRole("button", { name: "Reload saved variants" }),
      );
      fireEvent.click(
        await screen.findByRole("checkbox", {
          name: /reviewed the saved variants/i,
        }),
      );
      const storage = vi
        .spyOn(Storage.prototype, operation)
        .mockImplementation(() => {
          throw Error("Storage denied");
        });
      fireEvent.click(
        screen.getByRole("button", {
          name: "Start a new parent copy after review",
        }),
      );
      await screen.findByText(/Recovery data could not be cleared/);
      storage.mockRestore();
      expect(sessionStorage.getItem(key)).toBe(marker);
      expect(f.posts).toHaveLength(0);
      expect(
        screen.queryByRole("button", {
          name: "Resume selected variant inputs",
        }),
      ).toBeNull();
      fireEvent.click(
        screen.getByRole("button", {
          name: "Start a new parent copy after review",
        }),
      );
      await screen.findByRole("button", {
        name: "Resume selected variant inputs",
      });
      expect(sessionStorage.getItem(key)).toBeNull();
    },
  );
  it("keeps edited reconstruction local until separate-copy consent after finding its child", async () => {
    const f = fixture();
    f.lose();
    f.omitChildren(true);
    const view = render(<Studio path="/studio/library" notify={vi.fn()} />);
    await openDetail();
    resume();
    fireEvent.change(screen.getByLabelText("Resumed prompt"), {
      target: { value: "Earlier saved text" },
    });
    save();
    await screen.findByText("Child response lost");
    view.unmount();
    render(<Studio path="/studio/library" notify={vi.fn()} />);
    await openDetail();
    fireEvent.click(
      await screen.findByRole("button", { name: "Reconstruct earlier save" }),
    );
    fireEvent.change(screen.getByLabelText("Resumed prompt"), {
      target: { value: "New unsaved reconstructed edit" },
    });
    f.omitChildren(false);
    fireEvent.click(
      screen.getByRole("button", { name: "Reload saved variants" }),
    );
    await screen.findByText(/was found by exact receipt/);
    expect(screen.getByLabelText("Resumed prompt")).toHaveProperty(
      "value",
      "New unsaved reconstructed edit",
    );
    expect(
      screen.queryByRole("button", { name: "Save as new variant" }),
    ).toBeNull();
    fireEvent.click(
      screen.getByRole("checkbox", { name: /reviewed the saved variants/i }),
    );
    fireEvent.click(
      screen.getByRole("button", {
        name: "Start a new parent copy after review",
      }),
    );
    await screen.findByRole("button", { name: "Save as new variant" });
    expect(screen.getByLabelText("Resumed prompt")).toHaveProperty(
      "value",
      "New unsaved reconstructed edit",
    );
    expect(f.posts).toHaveLength(1);
  });
});
