// @vitest-environment jsdom
import {
  act,
  cleanup,
  fireEvent,
  render,
  screen,
  waitFor,
} from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { StudioBuilder } from "./studio-builder";

const mocks = vi.hoisted(() => {
  const request = vi.fn();
  const signal = new AbortController().signal;
  const current = { value: true };
  const api = { request, signal, isCurrent: () => current.value };
  return {
    request,
    signal,
    api,
    current,
    auth: { sessionId: "session-a", isLoaded: true, isSignedIn: true },
    workspace: {
      status: "ready",
      id: "workspace-a",
      actorId: "actor-a",
      generation: 1,
    },
  };
});
vi.mock("next/navigation", () => ({
  useSearchParams: () => new URLSearchParams(),
}));
vi.mock("@clerk/nextjs", () => ({ useAuth: () => mocks.auth }));
vi.mock("@/modules/creative/client/workspace-client", () => ({
  useWorkspace: () => mocks.workspace,
  workspaceScopeKey: (workspace: {
    id: string;
    actorId: string;
    generation: number;
  }) => JSON.stringify([workspace.actorId, workspace.id, workspace.generation]),
  useWorkspaceApi: () => mocks.api,
  uploadCreativeMedia: vi.fn(),
  invalidateGenerationQuote: vi.fn(),
}));
vi.mock("@/components/fastlane/app", () => ({ UploadArea: () => null }));
vi.mock("next/image", () => ({ default: () => null }));

const imageA = {
  id: "image-a",
  context: "custom",
  mimeType: "image/jpeg",
  bytes: 100,
  mediaType: "image",
  status: "ready",
  version: 3,
};
const imageB = {
  id: "image-b",
  context: "custom",
  mimeType: "image/webp",
  bytes: 777,
  mediaType: "image",
  status: "ready",
  version: 5,
};
const videoA = {
  id: "video-a",
  context: "custom",
  mimeType: "video/mp4",
  bytes: 200,
  mediaType: "video",
  status: "ready",
  version: 2,
};
const videoB = {
  id: "video-b",
  context: "custom",
  mimeType: "video/webm",
  bytes: 888,
  mediaType: "video",
  status: "ready",
  version: 7,
};
const deferred = <T,>() => {
  let resolve!: (value: T) => void;
  let reject!: (error: unknown) => void;
  const promise = new Promise<T>((yes, no) => {
    resolve = yes;
    reject = no;
  });
  return { promise, resolve, reject };
};
const mediaPath = (path: string) => path.includes("/creative/media?");
const queryFor = (path: string) =>
  new URLSearchParams(path.split("?")[1] ?? "");
let creativeNumber = 0;
let variantNumber = 0;
let page: (path: string) => unknown;
let create: (path: string, init: RequestInit) => unknown;
let variant: (path: string, init: RequestInit) => unknown;

beforeEach(() => {
  mocks.auth.sessionId = "session-a";
  mocks.auth.isLoaded = true;
  mocks.auth.isSignedIn = true;
  mocks.workspace.status = "ready";
  mocks.workspace.id = "workspace-a";
  mocks.workspace.actorId = "actor-a";
  mocks.workspace.generation = 1;
  mocks.current.value = true;
  creativeNumber = 0;
  variantNumber = 0;
  page = () => ({ media: [imageA, imageB, videoA], nextCursor: null });
  create = (_path, init) => {
    creativeNumber += 1;
    const body = JSON.parse(String(init.body));
    return {
      creative: {
        id: `creative-${creativeNumber}`,
        title: body.title,
        formatKey: "custom",
        modeKey: body.modeKey,
        version: 1,
      },
    };
  };
  variant = (_path, init) => {
    variantNumber += 1;
    const body = JSON.parse(String(init.body));
    return {
      variant: {
        id: `variant-${variantNumber}`,
        creativeId: "creative",
        draftInput: body.input,
        lifecycle: "draft",
      },
    };
  };
  mocks.request.mockReset();
  mocks.request.mockImplementation(async (path: string, init?: RequestInit) => {
    if (mediaPath(path)) return page(path);
    if (path.endsWith("/creative/sets?limit=100")) return { sets: [] };
    if (path === "/api/identity/workspaces/:workspaceId/preferences")
      return { workspace: { language: "Spanish", version: 4 } };
    if (path.endsWith("/creative/capabilities"))
      return {
        capabilities: [
          {
            formatKey: "talking-head-ugc",
            modeKey: "video",
            available: true,
            models: [{ key: "fixture-video-model", operation: "video" }],
            options: [],
          },
        ],
      };
    if (path.endsWith("/creative/quotes") && init?.method === "POST")
      return {
        quoteId: "quote-fixture",
        price: { credits: 7 },
        expiresAt: "2027-01-01T00:00:00.000Z",
        inputHash: "fixture-hash",
      };
    if (path.endsWith("/creative/creatives") && init?.method === "POST")
      return create(path, init);
    if (path.endsWith("/variants") && init?.method === "POST")
      return variant(path, init);
    if (path.includes("/creative/creatives/") && init?.method === "PATCH") {
      return {
        creative: {
          id: "creative-existing",
          title: JSON.parse(String(init.body)).title,
          formatKey: "custom",
          modeKey: "image",
          version: 2,
        },
      };
    }
    throw new Error(`Unexpected request: ${path}`);
  });
});
afterEach(cleanup);

function arrange() {
  const notify = vi.fn();
  const onSaved = vi.fn();
  const view = render(
    <StudioBuilder slug="custom" notify={notify} onSaved={onSaved} />,
  );
  return { notify, onSaved, view };
}
async function select(kind: "image" | "video", version: number) {
  const radio = await screen.findByRole("radio", {
    name: `Select ${kind} source version ${version}`,
  });
  fireEvent.click(radio);
  return radio;
}
async function chooseKind(kind: "image" | "video") {
  fireEvent.click(screen.getByRole("button", { name: kind }));
}
function saveCreateBodies() {
  return mocks.request.mock.calls
    .filter(
      ([path, init]) =>
        String(path).endsWith("/creative/creatives") &&
        (init as RequestInit)?.method === "POST",
    )
    .map(([, init]) => JSON.parse(String((init as RequestInit).body)));
}
function saveVariantBodies() {
  return mocks.request.mock.calls
    .filter(
      ([path, init]) =>
        String(path).endsWith("/variants") &&
        (init as RequestInit)?.method === "POST",
    )
    .map(([, init]) => JSON.parse(String((init as RequestInit).body)));
}

describe("Custom source draft flow", () => {
  it("keeps the generated-format save-and-quote workflow available", async () => {
    const notify = vi.fn();
    const onSaved = vi.fn();
    render(
      <StudioBuilder
        slug="talking-head-ugc"
        notify={notify}
        onSaved={onSaved}
      />,
    );
    fireEvent.change(await screen.findByLabelText("Script or prompt"), {
      target: { value: "A short product introduction." },
    });
    fireEvent.click(screen.getByRole("button", { name: "Save draft" }));
    await waitFor(() => expect(onSaved).toHaveBeenCalledTimes(1));
    expect(saveVariantBodies()[0]).toMatchObject({
      languagePreference: { version: 4, language: "es" },
    });
    expect(saveVariantBodies()[0].input.options).not.toHaveProperty("language");
    fireEvent.click(screen.getByRole("button", { name: "Get current quote" }));
    await screen.findByText("Server quote");
    const quoteCall = mocks.request.mock.calls.find(([path]) =>
      String(path).endsWith("/creative/quotes"),
    );
    expect(JSON.parse(String(quoteCall?.[1]?.body))).toMatchObject({
      formatKey: "talking-head-ugc",
      modeKey: "video",
      model: "fixture-video-model",
      prompt: "A short product introduction.",
    });
    expect(screen.getByText("7 credits")).toBeTruthy();
    expect(
      mocks.request.mock.calls.some(([path]) => String(path).endsWith("/jobs")),
    ).toBe(false);
    expect(notify).toHaveBeenCalledWith("Draft saved to the active workspace.");
  });

  it.each([
    ["image", "image-a", 3],
    ["video", "video-a", 2],
  ] as const)(
    "saves a ready %s source as an ungenerated draft with exact ID/version and optional notes",
    async (kind, mediaId, version) => {
      const { notify, onSaved } = arrange();
      if (kind === "video") await chooseKind("video");
      await select(kind, version);
      fireEvent.change(screen.getByLabelText("Optional notes"), {
        target: { value: "Keep the original framing." },
      });
      fireEvent.click(screen.getByRole("button", { name: "Save draft" }));
      await waitFor(() => expect(onSaved).toHaveBeenCalledTimes(1));
      expect(saveCreateBodies()).toEqual([
        expect.objectContaining({ formatKey: "custom", modeKey: kind }),
      ]);
      expect(saveVariantBodies()[0].input).toEqual({
        formatKey: "custom",
        modeKey: kind,
        media: [{ assetId: mediaId, version }],
        notes: "Keep the original framing.",
      });
      expect(saveVariantBodies()[0].input).not.toHaveProperty("prompt");
      expect(
        mocks.request.mock.calls.some(([path]) =>
          /\/quotes|\/jobs|\/capabilities/.test(String(path)),
        ),
      ).toBe(false);
      expect(
        screen.getByText(
          /This is a saved source draft\. No generation job or generated output was created\./,
        ),
      ).toBeTruthy();
      expect(notify).toHaveBeenCalledTimes(1);
    },
  );

  it.each([
    ["image", "video", "video-a", 2],
    ["video", "image", "image-a", 3],
  ] as const)(
    "requires a new creative to switch saved %s drafts to %s",
    async (initialKind, nextKind, mediaId, version) => {
      const { onSaved } = arrange();
      await chooseKind(initialKind);
      await select(initialKind, initialKind === "image" ? 3 : 2);
      fireEvent.click(screen.getByRole("button", { name: "Save draft" }));
      await waitFor(() => expect(onSaved).toHaveBeenCalledTimes(1));
      const originalId = saveCreateBodies()[0];

      await chooseKind(nextKind);
      expect((await screen.findByRole("alert")).textContent).toContain(
        `locked to ${initialKind}`,
      );
      expect(
        (
          screen.getByRole("button", {
            name: "Save a new draft revision",
          }) as HTMLButtonElement
        ).disabled,
      ).toBe(true);
      fireEvent.click(screen.getByRole("button", { name: "Start new draft" }));
      await select(nextKind, version);
      fireEvent.click(screen.getByRole("button", { name: "Save draft" }));
      await waitFor(() => expect(onSaved).toHaveBeenCalledTimes(2));
      expect(saveCreateBodies()).toHaveLength(2);
      expect(saveCreateBodies()[1].modeKey).toBe(nextKind);
      expect(saveVariantBodies()[1].input).toMatchObject({
        modeKey: nextKind,
        media: [{ assetId: mediaId, version }],
      });
      expect(saveVariantBodies()).toHaveLength(2);
      expect(originalId.modeKey).toBe(initialKind);
    },
  );

  it.each([
    ["image", "video", 3, 2],
    ["video", "image", 2, 3],
  ] as const)(
    "suppresses a late %s create after switching to %s while create is pending",
    async (initialKind, nextKind, initialVersion, nextVersion) => {
      const { notify, onSaved } = arrange();
      await chooseKind(initialKind);
      await select(initialKind, initialVersion);
      const pending = deferred<{
        creative: {
          id: string;
          title: string;
          formatKey: string;
          modeKey: string;
          version: number;
        };
      }>();
      create = () => pending.promise;
      fireEvent.click(screen.getByRole("button", { name: "Save draft" }));
      await waitFor(() => expect(saveCreateBodies()).toHaveLength(1));
      await chooseKind(nextKind);
      await select(nextKind, nextVersion);
      pending.resolve({
        creative: {
          id: `late-${initialKind}`,
          title: "Custom draft",
          formatKey: "custom",
          modeKey: initialKind,
          version: 1,
        },
      });
      await waitFor(() =>
        expect(
          screen.queryByText(new RegExp(`Saved draft late-${initialKind}`)),
        ).toBeNull(),
      );
      expect(saveVariantBodies()).toHaveLength(0);
      expect(onSaved).not.toHaveBeenCalled();
      expect(notify).not.toHaveBeenCalled();
      expect(
        (
          screen.getByRole("button", {
            name: "Save draft",
          }) as HTMLButtonElement
        ).disabled,
      ).toBe(false);
    },
  );

  it.each(["source", "notes"] as const)(
    "clears a failed-save error immediately when %s input changes",
    async (inputChange) => {
      arrange();
      await select("image", 3);
      create = async () => {
        throw new Error("Temporary source save failure");
      };
      fireEvent.click(screen.getByRole("button", { name: "Save draft" }));
      expect((await screen.findByRole("alert")).textContent).toContain(
        "Temporary source save failure",
      );

      if (inputChange === "source") {
        fireEvent.click(
          await screen.findByRole("radio", {
            name: "Select image source version 5",
          }),
        );
      } else {
        fireEvent.change(screen.getByLabelText("Optional notes"), {
          target: { value: "A new note belongs to a new draft input." },
        });
      }

      expect(screen.queryByRole("alert")).toBeNull();
    },
  );

  it.each(["source", "notes", "kind", "unmount"] as const)(
    "aborts the pending Custom source save when %s invalidates its owner",
    async (invalidation) => {
      const { view } = arrange();
      await select("image", 3);
      const pending = deferred<{
        creative: {
          id: string;
          title: string;
          formatKey: string;
          modeKey: string;
          version: number;
        };
      }>();
      create = () => pending.promise;
      fireEvent.click(screen.getByRole("button", { name: "Save draft" }));
      await waitFor(() => expect(saveCreateBodies()).toHaveLength(1));
      const createCall = mocks.request.mock.calls.find(
        ([path, init]) =>
          String(path).endsWith("/creative/creatives") &&
          (init as RequestInit | undefined)?.method === "POST",
      );
      const signal = (createCall?.[1] as RequestInit | undefined)?.signal;

      if (invalidation === "source") {
        fireEvent.click(
          await screen.findByRole("radio", {
            name: "Select image source version 5",
          }),
        );
      } else if (invalidation === "notes") {
        fireEvent.change(screen.getByLabelText("Optional notes"), {
          target: { value: "A changed note invalidates the in-flight draft." },
        });
      } else if (invalidation === "kind") {
        await chooseKind("video");
      } else {
        view.unmount();
      }

      expect(signal).toBeInstanceOf(AbortSignal);
      expect((signal as AbortSignal).aborted).toBe(true);
      pending.resolve({
        creative: {
          id: "invalidated-create",
          title: "Custom draft",
          formatKey: "custom",
          modeKey: "image",
          version: 1,
        },
      });
    },
  );

  it("aborts the pending variant save when Start new draft resets the saved draft", async () => {
    arrange();
    await select("image", 3);
    const pendingVariant = deferred<{
      variant: { id: string; draftInput: unknown; lifecycle: string };
    }>();
    variant = () => pendingVariant.promise;
    fireEvent.click(screen.getByRole("button", { name: "Save draft" }));
    await waitFor(() =>
      expect(
        mocks.request.mock.calls.some(([path]) =>
          String(path).endsWith("/variants"),
        ),
      ).toBe(true),
    );
    const variantCall = mocks.request.mock.calls.find(([path]) =>
      String(path).endsWith("/variants"),
    );
    const signal = (variantCall?.[1] as RequestInit | undefined)?.signal;
    fireEvent.click(
      await screen.findByRole("button", { name: "Start new draft" }),
    );
    expect(signal).toBeInstanceOf(AbortSignal);
    expect((signal as AbortSignal).aborted).toBe(true);
    pendingVariant.resolve({
      variant: { id: "stale-variant", draftInput: {}, lifecycle: "draft" },
    });
  });

  it("suppresses a pending save when the same user replaces the Clerk session", async () => {
    const { notify, onSaved, view } = arrange();
    await select("image", 3);
    const pending = deferred<{
      creative: {
        id: string;
        title: string;
        formatKey: string;
        modeKey: string;
        version: number;
      };
    }>();
    create = () => pending.promise;
    fireEvent.click(screen.getByRole("button", { name: "Save draft" }));
    await waitFor(() => expect(saveCreateBodies()).toHaveLength(1));
    const oldCreateCall = mocks.request.mock.calls.find(
      ([path, init]) =>
        String(path).endsWith("/creative/creatives") &&
        (init as RequestInit | undefined)?.method === "POST",
    );
    const oldSignal = (oldCreateCall?.[1] as RequestInit | undefined)?.signal;
    mocks.auth.sessionId = "session-b";
    view.rerender(
      <StudioBuilder slug="custom" notify={notify} onSaved={onSaved} />,
    );
    expect(oldSignal).toBeInstanceOf(AbortSignal);
    expect((oldSignal as AbortSignal).aborted).toBe(true);
    await select("image", 3);
    create = (_path, init) => {
      creativeNumber += 1;
      const body = JSON.parse(String(init.body));
      return {
        creative: {
          id: `creative-${creativeNumber}`,
          title: body.title,
          formatKey: "custom",
          modeKey: body.modeKey,
          version: 1,
        },
      };
    };
    fireEvent.click(screen.getByRole("button", { name: "Save draft" }));
    await waitFor(() => expect(onSaved).toHaveBeenCalledTimes(1));
    pending.reject(new Error("late old-session failure"));
    await Promise.resolve();
    expect(saveVariantBodies()).toHaveLength(1);
    expect(screen.queryByRole("alert")).toBeNull();
    expect(onSaved).toHaveBeenCalledTimes(1);
    expect(notify).toHaveBeenCalledTimes(1);
  });

  it("finds a source beyond page one, preserves the selected exact version through duplicate rows, and exhausts pagination", async () => {
    const { onSaved } = arrange();
    page = (path) =>
      queryFor(path).has("cursor")
        ? { media: [{ ...imageA }, imageB], nextCursor: null }
        : { media: [imageA], nextCursor: "page-2" };
    fireEvent.change(screen.getByLabelText("Find in workspace media"), {
      target: { value: "product" },
    });
    await waitFor(() =>
      expect(
        mocks.request.mock.calls.some(
          ([path]) =>
            mediaPath(String(path)) &&
            queryFor(String(path)).get("search") === "product",
        ),
      ).toBe(true),
    );
    const pageOneSelection = await screen.findByRole("radio", {
      name: "Select image source version 3",
    });
    fireEvent.click(pageOneSelection);
    await screen.findByRole("button", { name: "Load more" });
    fireEvent.click(screen.getByRole("button", { name: "Load more" }));
    expect(
      (
        (await screen.findByRole("radio", {
          name: "Select image source version 3",
        })) as HTMLInputElement
      ).checked,
    ).toBe(true);
    const selected = await screen.findByRole("radio", {
      name: "Select image source version 5",
    });
    fireEvent.click(selected);
    expect((selected as HTMLInputElement).checked).toBe(true);
    expect(screen.getByText(/image · image\/webp · 777 bytes/)).toBeTruthy();
    expect(screen.queryByRole("button", { name: "Load more" })).toBeNull();
    fireEvent.click(screen.getByRole("button", { name: "Save draft" }));
    await waitFor(() => expect(onSaved).toHaveBeenCalledTimes(1));
    expect(saveVariantBodies()[0].input.media).toEqual([
      { assetId: "image-b", version: 5 },
    ]);
  });

  it("makes an opposite-kind source on page two selectable after resetting the kind filter", async () => {
    const { onSaved } = arrange();
    page = (path) =>
      queryFor(path).has("cursor")
        ? { media: [videoB], nextCursor: null }
        : { media: [imageA, videoA], nextCursor: "video-page-2" };
    await chooseKind("video");
    expect(
      await screen.findByRole("radio", {
        name: "Select video source version 2",
      }),
    ).toBeTruthy();
    fireEvent.click(await screen.findByRole("button", { name: "Load more" }));
    fireEvent.click(
      await screen.findByRole("radio", {
        name: "Select video source version 7",
      }),
    );
    fireEvent.click(screen.getByRole("button", { name: "Save draft" }));
    await waitFor(() => expect(onSaved).toHaveBeenCalledTimes(1));
    expect(saveCreateBodies()[0].modeKey).toBe("video");
    expect(saveVariantBodies()[0].input.media).toEqual([
      { assetId: "video-b", version: 7 },
    ]);
  });

  it("retains a failed page cursor and offers retry, then stops when the page has no next cursor", async () => {
    arrange();
    let attempts = 0;
    page = (path) => {
      if (queryFor(path).has("cursor")) {
        attempts += 1;
        if (attempts === 1) throw new Error("Temporary page failure");
        return { media: [imageB], nextCursor: null };
      }
      return { media: [imageA], nextCursor: "retry-me" };
    };
    fireEvent.change(screen.getByLabelText("Find in workspace media"), {
      target: { value: "retry" },
    });
    await screen.findByRole("button", { name: "Load more" });
    fireEvent.click(screen.getByRole("button", { name: "Load more" }));
    expect((await screen.findByRole("alert")).textContent).toContain(
      "Temporary page failure",
    );
    fireEvent.click(screen.getByRole("button", { name: "Retry page" }));
    await screen.findByRole("radio", { name: "Select image source version 5" });
    expect(attempts).toBe(2);
    expect(
      queryFor(
        String(
          mocks.request.mock.calls
            .filter(([path]) => mediaPath(String(path)))
            .slice(-1)[0][0],
        ),
      ).get("cursor"),
    ).toBe("retry-me");
    expect(screen.queryByRole("button", { name: "Load more" })).toBeNull();
  });

  it("issues only one request for synchronously doubled Load more events", async () => {
    arrange();
    const pending = deferred<{
      media: (typeof imageB)[];
      nextCursor: string | null;
    }>();
    page = (path) =>
      queryFor(path).has("cursor")
        ? pending.promise
        : { media: [imageA], nextCursor: "single-flight-cursor" };
    fireEvent.change(screen.getByLabelText("Find in workspace media"), {
      target: { value: "single-flight" },
    });
    const button = await screen.findByRole("button", { name: "Load more" });
    act(() => {
      fireEvent.click(button);
      fireEvent.click(button);
    });
    await waitFor(() =>
      expect(
        mocks.request.mock.calls.filter(
          ([path]) =>
            mediaPath(String(path)) &&
            queryFor(String(path)).get("cursor") === "single-flight-cursor",
        ),
      ).toHaveLength(1),
    );
    pending.resolve({ media: [imageB], nextCursor: null });
  });

  it("does not dispatch a retained Load more action after API freshness is lost", async () => {
    arrange();
    page = (path) =>
      queryFor(path).has("cursor")
        ? { media: [imageB], nextCursor: null }
        : { media: [imageA], nextCursor: "stale-scope-cursor" };
    fireEvent.change(screen.getByLabelText("Find in workspace media"), {
      target: { value: "stale-scope" },
    });
    const button = await screen.findByRole("button", { name: "Load more" });
    mocks.current.value = false;
    fireEvent.click(button);
    expect(
      mocks.request.mock.calls.some(
        ([path]) =>
          mediaPath(String(path)) &&
          queryFor(String(path)).get("cursor") === "stale-scope-cursor",
      ),
    ).toBe(false);
  });

  it("does not let a stale page rejection or finally clear a newer page request", async () => {
    arrange();
    const oldPage = deferred<{
      media: (typeof imageB)[];
      nextCursor: string | null;
    }>();
    const newPage = deferred<{
      media: (typeof imageB)[];
      nextCursor: string | null;
    }>();
    page = (path) => {
      const query = queryFor(path);
      if (!query.has("cursor"))
        return {
          media: [imageA],
          nextCursor:
            query.get("search") === "new" ? "new-cursor" : "old-cursor",
        };
      return query.get("cursor") === "old-cursor"
        ? oldPage.promise
        : newPage.promise;
    };
    fireEvent.change(screen.getByLabelText("Find in workspace media"), {
      target: { value: "old" },
    });
    fireEvent.click(await screen.findByRole("button", { name: "Load more" }));
    fireEvent.change(screen.getByLabelText("Find in workspace media"), {
      target: { value: "new" },
    });
    await waitFor(() =>
      expect(
        mocks.request.mock.calls.some(
          ([path]) =>
            mediaPath(String(path)) &&
            queryFor(String(path)).get("search") === "new",
        ),
      ).toBe(true),
    );
    fireEvent.click(await screen.findByRole("button", { name: "Load more" }));
    expect(
      await screen.findByRole("button", { name: "Loading more…" }),
    ).toBeTruthy();
    oldPage.reject(new Error("stale page failed"));
    await Promise.resolve();
    expect(screen.queryByText("stale page failed")).toBeNull();
    expect(screen.getByRole("button", { name: "Loading more…" })).toBeTruthy();
    newPage.resolve({ media: [imageB], nextCursor: null });
    await screen.findByRole("radio", { name: "Select image source version 5" });
    expect(screen.queryByRole("button", { name: "Loading more…" })).toBeNull();
  });

  it("stops a repeated cursor and ignores a pending page after the search scope resets", async () => {
    arrange();
    page = (path) =>
      queryFor(path).has("cursor")
        ? { media: [imageB], nextCursor: "repeat" }
        : { media: [imageA], nextCursor: "repeat" };
    fireEvent.change(screen.getByLabelText("Find in workspace media"), {
      target: { value: "repeat" },
    });
    await screen.findByRole("button", { name: "Load more" });
    fireEvent.click(screen.getByRole("button", { name: "Load more" }));
    expect((await screen.findByRole("alert")).textContent).toContain(
      "repeated cursor",
    );
    expect(screen.queryByRole("button", { name: "Load more" })).toBeNull();

    const pageWait = deferred<{
      media: (typeof imageB)[];
      nextCursor: string | null;
    }>();
    page = (path) =>
      queryFor(path).has("cursor")
        ? pageWait.promise
        : { media: [imageA], nextCursor: "pending" };
    fireEvent.change(screen.getByLabelText("Find in workspace media"), {
      target: { value: "old-query" },
    });
    await screen.findByRole("button", { name: "Load more" });
    fireEvent.click(screen.getByRole("button", { name: "Load more" }));
    fireEvent.change(screen.getByLabelText("Find in workspace media"), {
      target: { value: "new-query" },
    });
    await waitFor(() =>
      expect(
        mocks.request.mock.calls.some(
          ([path]) =>
            mediaPath(String(path)) &&
            queryFor(String(path)).get("search") === "new-query",
        ),
      ).toBe(true),
    );
    pageWait.resolve({ media: [imageB], nextCursor: null });
    await waitFor(() =>
      expect(screen.queryByText(/image · image\/webp · 777 bytes/)).toBeNull(),
    );
  });
});

// These direct API fixtures do not mount Identity; real refresh recovery has its own mounted suite.
vi.mock("./reviewed-brand-recovery", async (importOriginal) => ({
  ...(await importOriginal<typeof import("./reviewed-brand-recovery")>()),
  useBrandRecoveryScope: () => ({
    key: "direct-api-fixture",
    journey: "test",
    authorized: () => false,
  }),
}));
