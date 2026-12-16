// @vitest-environment jsdom
import {
  act,
  cleanup,
  fireEvent,
  render,
  screen,
  waitFor,
} from "@testing-library/react";
import type { ComponentProps, ReactNode } from "react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { Studio, synchronizeStudioScriptDraft } from "./studio";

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

vi.mock("@/lib/client/api-fetch", () => ({
  useWorkspaceApi: () => ({
    request: (path: string, init?: RequestInit) => request(path, init),
    isCurrent: () => true,
  }),
}));

vi.mock("@/modules/creative/presentation/studio-builder", () => ({
  StudioBuilder: () => null,
}));

vi.mock("./app", () => ({ UploadArea: () => null }));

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
    authState.sessionId = "session-test";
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
