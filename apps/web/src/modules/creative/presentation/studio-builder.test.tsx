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
import { afterEach, expect, it, vi } from "vitest";
import { ApiError } from "@/lib/client/api-fetch";
import { StudioBuilder } from "./studio-builder";

const uploadState = vi.hoisted(() => ({
  upload: vi.fn(),
  onFiles: null as null | ((files: File[]) => void),
}));
const { request, api } = vi.hoisted(() => {
  const request =
    vi.fn<(path: string, init?: RequestInit) => Promise<unknown>>();
  return { request, api: { request, isCurrent: () => true } };
});
vi.mock("@clerk/nextjs", () => ({
  useAuth: () => ({
    isLoaded: true,
    isSignedIn: true,
    sessionId: "checked-session",
  }),
}));
const search = vi.hoisted(() => ({ query: "" }));
vi.mock("next/navigation", () => ({
  useSearchParams: () => new URLSearchParams(search.query),
}));
const workspaceState = vi.hoisted(() => ({
  snapshot: {
    status: "ready" as "ready" | "loading" | "unavailable",
    id: "workspace" as string | undefined,
    actorId: "actor" as string | undefined,
    generation: 1 as string | number,
  },
}));
const client = { current: api };
vi.mock("@/modules/creative/client/workspace-client", () => ({
  useWorkspace: () => workspaceState.snapshot,
  useWorkspaceApi: () => client.current,
  workspaceScopeKey: ({
    status,
    actorId,
    id,
    generation,
  }: {
    status: string;
    actorId?: string;
    id?: string;
    generation: string | number;
  }) => `${status}:${actorId ?? "none"}:${id ?? "none"}:${generation}`,
  uploadCreativeMedia: uploadState.upload,
}));
vi.mock("@/components/fastlane/app", () => ({
  UploadArea: ({ onFiles }: { onFiles: (files: File[]) => void }) => {
    uploadState.onFiles = onFiles;
    return (
      <button
        type="button"
        onClick={() =>
          onFiles([new File(["image"], "test.png", { type: "image/png" })])
        }
      >
        Upload test file
      </button>
    );
  },
}));
vi.mock("@/components/fastlane/ui", () => ({
  Button: ({
    children,
    href,
    ...props
  }: ComponentProps<"button"> & { href?: string }) =>
    href ? (
      <a href={href}>{children}</a>
    ) : (
      <button type="button" {...props}>
        {children}
      </button>
    ),
  Empty: ({ title, description }: { title: string; description: string }) => (
    <div>
      {title}
      {description}
    </div>
  ),
  PageHeader: ({ title }: { title: string }) => <h1>{title}</h1>,
  Pills: ({
    items,
    value,
  }: {
    items: string[];
    value: string;
    children?: ReactNode;
  }) => <span>{items.includes(value) ? value : ""}</span>,
}));
afterEach(() => {
  client.current = api;
  cleanup();
  search.query = "";
  workspaceState.snapshot = {
    status: "ready",
    id: "workspace",
    actorId: "actor",
    generation: 1,
  };
  uploadState.upload.mockReset();
  uploadState.onFiles = null;
});

it("loads older compatible sets and saves the selected member versions in order after a retry", async () => {
  request.mockReset();
  const older = {
    id: "older",
    name: "Earlier references",
    version: 4,
    mediaType: "image",
    members: [
      { mediaId: "second", mediaVersion: 3, position: 0 },
      { mediaId: "first", mediaVersion: 6, position: 1 },
    ],
  };
  const newer = {
    ...older,
    id: "recent",
    name: "New clip",
    mediaType: "video",
  };
  let pages = 0;
  request.mockImplementation(async (path) => {
    if (path.endsWith("/creative/capabilities")) return { capabilities: [] };
    if (path.includes("/creative/media?")) return { media: [] };
    if (path.includes("/creative/sets?")) {
      const cursor = new URL(path, "https://app.invalid").searchParams.get(
        "cursor",
      );
      if (!cursor) return { sets: [newer], nextCursor: "next+page" };
      expect(cursor).toBe("next+page");
      if (++pages === 1) throw new Error("Sets temporarily unavailable");
      return { sets: [older], nextCursor: null };
    }
    if (path.endsWith("/creative/variants"))
      return { creative: { id: "saved" }, variant: { id: "variant" } };
    throw new Error(`Unexpected request ${path}`);
  });
  render(<StudioBuilder slug="slideshow" notify={vi.fn()} onSaved={vi.fn()} />);
  fireEvent.click(
    await screen.findByRole("button", { name: "Load more sets" }),
  );
  fireEvent.click(await screen.findByRole("button", { name: "Retry sets" }));
  fireEvent.click(
    await screen.findByRole("checkbox", { name: /Earlier references/ }),
  );
  expect(screen.queryByText(/New clip/)).toBeNull();
  expect(screen.queryByRole("button", { name: "Load more sets" })).toBeNull();
  fireEvent.change(screen.getByLabelText("Script or prompt"), {
    target: { value: "Two reference images" },
  });
  fireEvent.click(screen.getByRole("button", { name: "Save draft" }));
  await waitFor(() =>
    expect(
      request.mock.calls.some(([path]) => path.endsWith("/variants")),
    ).toBe(true),
  );
  const write = request.mock.calls.find(([path]) => path.endsWith("/variants"));
  expect(JSON.parse(String(write?.[1]?.body)).input.sets).toEqual([
    {
      setId: "older",
      version: 4,
      members: [
        { assetId: "second", version: 3 },
        { assetId: "first", version: 6 },
      ],
    },
  ]);
  expect(pages).toBe(2);
});

it("saves Wall of Text as an image draft while its static renderer remains unavailable", async () => {
  request.mockReset();
  request.mockImplementation(async (path, init) => {
    if (path.endsWith("/creative/capabilities")) return { capabilities: [] };
    if (path.includes("/creative/media?")) return { media: [] };
    if (path.includes("/creative/sets?")) return { sets: [] };
    if (path.endsWith("/creative/variants") && init?.method === "POST")
      return {
        creative: {
          ...JSON.parse(String(init.body)).creative,
          id: "saved-wall",
          version: 1,
        },
        variant: {
          id: "wall-variant",
          creativeId: "saved-wall",
          inputHash: "draft-hash",
        },
      };
    throw new Error(`Unexpected Wall of Text request: ${path}`);
  });
  render(
    <StudioBuilder slug="wall-of-text" notify={vi.fn()} onSaved={vi.fn()} />,
  );
  await screen.findByText(
    "Wall of Text static image composition is unavailable. You can save an image draft; generation is not enabled.",
  );
  fireEvent.change(screen.getByLabelText("Script or prompt"), {
    target: { value: "A clear statement" },
  });
  fireEvent.click(screen.getByRole("button", { name: "Save draft" }));
  await waitFor(() =>
    expect(
      request.mock.calls.some(([path]) => path.endsWith("/variants")),
    ).toBe(true),
  );
  const writes = request.mock.calls.filter(
    ([, init]) => init?.method === "POST",
  );
  expect(writes.map(([, init]) => JSON.parse(String(init?.body)))).toEqual([
    {
      creative: {
        title: "Wall of Text draft",
        formatKey: "wall-of-text",
        modeKey: "image",
        origin: { source: "studio" },
      },
      input: {
        formatKey: "wall-of-text",
        modeKey: "image",
        prompt: "A clear statement",
        options: {},
        media: [],
        sets: [],
      },
      script: "A clear statement",
      language: "workspace",
    },
  ]);
  expect(
    (
      screen.getByRole("button", {
        name: "Get current quote",
      }) as HTMLButtonElement
    ).disabled,
  ).toBe(true);
  expect(
    request.mock.calls.some(([path]) => /\/(quotes|jobs)$/.test(path)),
  ).toBe(false);
});

const image = {
  id: "image-a",
  version: 2,
  mediaType: "image",
  status: "ready",
  mimeType: "image/png",
  bytes: 100,
};
const referenceSet = {
  id: "set-a",
  name: "Reference set",
  version: 3,
  mediaType: "image",
  members: [{ mediaId: image.id, mediaVersion: 2, position: 0 }],
};
function configureBuilder({
  variantConflict = false,
  titleConflict = false,
  paged = false,
}: {
  variantConflict?: boolean;
  titleConflict?: boolean;
  paged?: boolean;
} = {}) {
  request.mockReset();
  let variantWrites = 0;
  let setReads = 0;
  request.mockImplementation(async (path, init) => {
    if (path.endsWith("/capabilities"))
      return {
        capabilities: [
          {
            formatKey: "slideshow",
            modeKey: "slideshow",
            available: false,
            options: ["language", "captionStyle"],
          },
        ],
      };
    if (path.includes("/media?"))
      return path.includes("cursor=")
        ? { media: [{ ...image, version: 9 }], nextCursor: null }
        : { media: [image], nextCursor: paged ? "older" : null };
    if (path.includes("/sets?"))
      return {
        sets: [
          { ...referenceSet, version: ++setReads === 1 ? 3 : 4 },
          { ...referenceSet, id: "empty", name: "Empty set", members: [] },
        ],
      };
    if (init?.method === "PATCH" && titleConflict)
      throw new ApiError("CONFLICT", "Title changed", 409);
    if (path.endsWith("/variants")) {
      if (variantConflict && ++variantWrites === 1)
        throw new ApiError("CONFLICT", "Selected media changed", 409);
      const { creative } = JSON.parse(String(init?.body));
      return {
        creative: creative
          ? { ...creative, id: "draft", version: 1 }
          : undefined,
        variant: { id: "variant" },
      };
    }
    throw Error(`Unexpected ${path}`);
  });
}
it("retries the entire first save after choosing a supported script language, then revises only the saved parent", async () => {
  configureBuilder();
  const original = request.getMockImplementation();
  if (!original) throw Error("Missing transport");
  const writes: string[] = [];
  request.mockImplementation((path, init) => {
    if (init?.method === "POST") {
      writes.push(path);
      if (JSON.parse(String(init.body)).language === "workspace")
        return Promise.reject(
          new ApiError("VALIDATION_ERROR", "Choose a supported language.", 400),
        );
    }
    return original(path, init);
  });
  const onSaved = vi.fn();
  render(<StudioBuilder slug="slideshow" notify={vi.fn()} onSaved={onSaved} />);
  await screen.findByLabelText("Caption style");
  const script = screen.getByLabelText("Script or prompt");
  fireEvent.change(script, { target: { value: "Bonjour" } });
  fireEvent.click(screen.getByRole("button", { name: "Save draft" }));
  await screen.findByText("Choose a supported language.");
  expect(onSaved).not.toHaveBeenCalled();
  expect(script).toHaveProperty("value", "Bonjour");
  fireEvent.change(screen.getByLabelText("Script language"), {
    target: { value: "fr" },
  });
  fireEvent.click(screen.getByRole("button", { name: "Save draft" }));
  fireEvent.click(
    await screen.findByRole("button", { name: "Save a new draft revision" }),
  );
  await waitFor(() => expect(onSaved).toHaveBeenCalledTimes(2));
  expect(writes).toEqual([
    "/api/workspaces/:workspaceId/creative/variants",
    "/api/workspaces/:workspaceId/creative/variants",
    "/api/workspaces/:workspaceId/creative/creatives/draft/variants",
  ]);
});
it("offers explicit choice reload only after a linked variant conflict and retains text inputs", async () => {
  configureBuilder({ variantConflict: true });
  render(<StudioBuilder slug="slideshow" notify={vi.fn()} onSaved={vi.fn()} />);
  fireEvent.click(
    await screen.findByRole("checkbox", { name: /Reference set/ }),
  );
  fireEvent.change(screen.getByLabelText("Draft title"), {
    target: { value: "Retained title" },
  });
  fireEvent.change(screen.getByLabelText("Script language"), {
    target: { value: "es" },
  });
  fireEvent.change(screen.getByLabelText("Caption style"), {
    target: { value: "Outline" },
  });
  fireEvent.change(screen.getByLabelText("Script or prompt"), {
    target: { value: "Retained prompt" },
  });
  fireEvent.click(screen.getByRole("button", { name: "Save draft" }));
  await screen.findByText("Selected media changed");
  const variants = () =>
    request.mock.calls.filter(([path]) => path.endsWith("/variants"));
  expect(variants()).toHaveLength(1);
  fireEvent.click(screen.getByRole("button", { name: "Reload media choices" }));
  await waitFor(() =>
    expect(
      (
        screen.getByRole("checkbox", {
          name: /Reference set/,
        }) as HTMLInputElement
      ).checked,
    ).toBe(false),
  );
  expect(screen.getByDisplayValue("Retained prompt")).toBeTruthy();
  expect(screen.getByDisplayValue("Retained title")).toBeTruthy();
  expect(screen.getByDisplayValue("Spanish")).toBeTruthy();
  expect(screen.getByDisplayValue("Outline")).toBeTruthy();
  expect(variants()).toHaveLength(1);
  fireEvent.click(screen.getByRole("checkbox", { name: /Reference set/ }));
  fireEvent.click(screen.getByRole("button", { name: "Save draft" }));
  await screen.findByRole("button", { name: "Save a new draft revision" });
  expect(variants()).toHaveLength(2);
  const retried = JSON.parse(String(variants()[1][1]?.body));
  expect(retried.input.options).toEqual({ captionStyle: "Outline" });
  expect(retried).toMatchObject({
    input: {
      prompt: "Retained prompt",
      sets: [
        {
          setId: "set-a",
          version: 4,
          members: [{ assetId: "image-a", version: 2 }],
        },
      ],
    },
    language: "es",
  });
});
it("prevents empty sets and overlapping direct/set media selections", async () => {
  configureBuilder();
  render(<StudioBuilder slug="slideshow" notify={vi.fn()} onSaved={vi.fn()} />);
  const set = await screen.findByRole("checkbox", { name: /Reference set/ });
  expect(
    (screen.getByRole("checkbox", { name: /Empty set/ }) as HTMLInputElement)
      .disabled,
  ).toBe(true);
  fireEvent.click(set);
  expect(
    (screen.getByRole("checkbox", { name: /Select media/ }) as HTMLInputElement)
      .disabled,
  ).toBe(true);
});
it("keeps the selected media version unchanged when pagination repeats that asset with a newer version", async () => {
  configureBuilder({ paged: true });
  render(<StudioBuilder slug="slideshow" notify={vi.fn()} onSaved={vi.fn()} />);
  fireEvent.click(
    await screen.findByRole("checkbox", { name: /Select media/ }),
  );
  fireEvent.click(screen.getByRole("button", { name: "Load more" }));
  await waitFor(() =>
    expect(screen.queryByRole("button", { name: "Load more" })).toBeNull(),
  );
  fireEvent.click(screen.getByRole("button", { name: "Save draft" }));
  await waitFor(() =>
    expect(
      request.mock.calls.some(([path]) => path.endsWith("/variants")),
    ).toBe(true),
  );
  expect(
    JSON.parse(
      String(
        request.mock.calls.find(([path]) => path.endsWith("/variants"))?.[1]
          ?.body,
      ),
    ).input.media,
  ).toEqual([{ assetId: image.id, version: 2 }]);
});
it("keeps media recovery separate from title conflicts and variants without media", async () => {
  configureBuilder({ titleConflict: true });
  render(<StudioBuilder slug="slideshow" notify={vi.fn()} onSaved={vi.fn()} />);
  await screen.findByRole("checkbox", { name: /Reference set/ });
  fireEvent.click(screen.getByRole("button", { name: "Save draft" }));
  await screen.findByRole("button", { name: "Save a new draft revision" });
  fireEvent.change(screen.getByLabelText("Draft title"), {
    target: { value: "Changed title" },
  });
  fireEvent.click(
    screen.getByRole("button", { name: "Save a new draft revision" }),
  );
  await screen.findByText("Title changed");
  expect(
    screen.queryByRole("button", { name: "Reload media choices" }),
  ).toBeNull();
  cleanup();
  configureBuilder({ variantConflict: true });
  render(<StudioBuilder slug="slideshow" notify={vi.fn()} onSaved={vi.fn()} />);
  await screen.findByRole("checkbox", { name: /Reference set/ });
  fireEvent.click(screen.getByRole("button", { name: "Save draft" }));
  await screen.findByText("Selected media changed");
  expect(
    screen.queryByRole("button", { name: "Reload media choices" }),
  ).toBeNull();
});
it("blocks overlapping sets and caps selected direct media and sets at ten", async () => {
  configureBuilder();
  const original = request.getMockImplementation();
  if (!original) throw Error("Missing transport");
  request.mockImplementation((path, init) =>
    path.includes("/sets?")
      ? Promise.resolve({
          sets: [
            referenceSet,
            { ...referenceSet, id: "overlap", name: "Overlapping set" },
            ...Array.from({ length: 10 }, (_, index) => ({
              ...referenceSet,
              id: `set-${index}`,
              name: `Independent set ${index}`,
              members: [
                { mediaId: `asset-${index}`, mediaVersion: 1, position: 0 },
              ],
            })),
          ],
        })
      : path.includes("/media?")
        ? Promise.resolve({
            media: Array.from({ length: 11 }, (_, index) => ({
              ...image,
              id: `direct-${index}`,
            })),
          })
        : original(path, init),
  );
  render(<StudioBuilder slug="slideshow" notify={vi.fn()} onSaved={vi.fn()} />);
  fireEvent.click(
    await screen.findByRole("checkbox", { name: /Reference set/ }),
  );
  expect(
    (
      screen.getByRole("checkbox", {
        name: /Overlapping set/,
      }) as HTMLInputElement
    ).disabled,
  ).toBe(true);
  for (let index = 0; index < 9; index++)
    fireEvent.click(
      screen.getByRole("checkbox", {
        name: new RegExp(`Independent set ${index} `),
      }),
    );
  expect(
    (
      screen.getByRole("checkbox", {
        name: /Independent set 9 /,
      }) as HTMLInputElement
    ).disabled,
  ).toBe(true);
  for (let index = 0; index < 10; index++)
    fireEvent.click(
      screen.getByRole("checkbox", {
        name: `Select media direct-${index} version 2`,
      }),
    );
  expect(
    (
      screen.getByRole("checkbox", {
        name: "Select media direct-10 version 2",
      }) as HTMLInputElement
    ).disabled,
  ).toBe(true);
});
it("preserves selected set members and versions when a later page repeats a changed set", async () => {
  configureBuilder();
  const original = request.getMockImplementation();
  if (!original) throw Error("Missing transport");
  request.mockImplementation((path, init) =>
    path.includes("/sets?")
      ? Promise.resolve(
          path.includes("cursor=")
            ? {
                sets: [
                  {
                    ...referenceSet,
                    version: 8,
                    members: [
                      { mediaId: "replacement", mediaVersion: 9, position: 0 },
                    ],
                  },
                ],
                nextCursor: null,
              }
            : { sets: [referenceSet], nextCursor: "more" },
        )
      : original(path, init),
  );
  render(<StudioBuilder slug="slideshow" notify={vi.fn()} onSaved={vi.fn()} />);
  fireEvent.click(
    await screen.findByRole("checkbox", { name: /Reference set/ }),
  );
  fireEvent.click(screen.getByRole("button", { name: "Load more sets" }));
  await waitFor(() =>
    expect(screen.queryByRole("button", { name: "Load more sets" })).toBeNull(),
  );
  fireEvent.click(screen.getByRole("button", { name: "Save draft" }));
  await waitFor(() =>
    expect(
      request.mock.calls.some(([path]) => path.endsWith("/variants")),
    ).toBe(true),
  );
  expect(
    JSON.parse(
      String(
        request.mock.calls.find(([path]) => path.endsWith("/variants"))?.[1]
          ?.body,
      ),
    ).input.sets,
  ).toEqual([
    {
      setId: "set-a",
      version: 3,
      members: [{ assetId: "image-a", version: 2 }],
    },
  ]);
});
it("rejects uploads while initial choices are held and blocks save during an active upload", async () => {
  configureBuilder();
  const original = request.getMockImplementation();
  if (!original) throw Error("Missing transport");
  let finishRead!: (value: unknown) => void;
  request.mockImplementation((path, init) =>
    path.includes("/media?")
      ? new Promise((resolve) => {
          finishRead = resolve;
        })
      : original(path, init),
  );
  uploadState.upload.mockResolvedValue({ ...image, id: "uploaded" });
  render(<StudioBuilder slug="slideshow" notify={vi.fn()} onSaved={vi.fn()} />);
  uploadState.onFiles?.([
    new File(["image"], "upload.png", { type: "image/png" }),
  ]);
  expect(uploadState.upload).not.toHaveBeenCalled();
  await act(async () => finishRead({ media: [image] }));
  let finishUpload!: (value: unknown) => void;
  uploadState.upload.mockImplementation(
    () =>
      new Promise((resolve) => {
        finishUpload = resolve;
      }),
  );
  fireEvent.click(screen.getByRole("button", { name: "Upload test file" }));
  expect(
    (screen.getByRole("button", { name: "Save draft" }) as HTMLButtonElement)
      .disabled,
  ).toBe(true);
  fireEvent.click(screen.getByRole("button", { name: "Save draft" }));
  expect(request.mock.calls.some(([path]) => path.endsWith("/variants"))).toBe(
    false,
  );
  await act(async () => finishUpload({ ...image, id: "uploaded" }));
  expect(
    (
      screen.getByRole("checkbox", {
        name: "Select media uploaded version 2",
      }) as HTMLInputElement
    ).checked,
  ).toBe(true);
});
it.each(["preview", "upload"])(
  "keeps checked direct media visible after a failed %s action",
  async (action) => {
    configureBuilder();
    const original = request.getMockImplementation();
    if (!original) throw Error("Missing transport");
    request.mockImplementation((path, init) =>
      path.includes("/access?")
        ? Promise.reject(Error("Preview unavailable"))
        : original(path, init),
    );
    uploadState.upload.mockRejectedValue(Error("Upload unavailable"));
    render(
      <StudioBuilder slug="slideshow" notify={vi.fn()} onSaved={vi.fn()} />,
    );
    fireEvent.click(
      await screen.findByRole("checkbox", {
        name: "Select media image-a version 2",
      }),
    );
    fireEvent.click(
      screen.getByRole("button", {
        name: action === "preview" ? "Preview" : "Upload test file",
      }),
    );
    await screen.findByText(
      action === "preview" ? "Preview unavailable" : "Upload unavailable",
    );
    expect(
      (
        screen.getByRole("checkbox", {
          name: "Select media image-a version 2",
        }) as HTMLInputElement
      ).checked,
    ).toBe(true);
    fireEvent.click(
      screen.getByRole("checkbox", { name: "Select media image-a version 2" }),
    );
    expect(
      (
        screen.getByRole("checkbox", {
          name: /Reference set/,
        }) as HTMLInputElement
      ).disabled,
    ).toBe(false);
  },
);
it("requires every selected upload to resolve to a visible compatible snapshot before any save", async () => {
  configureBuilder();
  uploadState.upload.mockResolvedValue({
    ...image,
    id: "incompatible-upload",
    mediaType: "video",
  });
  render(<StudioBuilder slug="slideshow" notify={vi.fn()} onSaved={vi.fn()} />);
  await screen.findByRole("checkbox", { name: /Reference set/ });
  fireEvent.click(screen.getByRole("button", { name: "Upload test file" }));
  await waitFor(() =>
    expect(
      (screen.getByRole("button", { name: "Save draft" }) as HTMLButtonElement)
        .disabled,
    ).toBe(false),
  );
  fireEvent.click(screen.getByRole("button", { name: "Save draft" }));
  await screen.findByText(
    "A selected source is unavailable. Reload media choices before saving.",
  );
  expect(
    request.mock.calls.some(
      ([path]) => path.endsWith("/creatives") || path.endsWith("/variants"),
    ),
  ).toBe(false);
  expect(
    screen.getByRole("button", { name: "Reload media choices" }),
  ).toBeTruthy();
});
it("rejects uploads while stale selection recovery awaits explicit reload", async () => {
  configureBuilder({ variantConflict: true });
  uploadState.upload.mockResolvedValue({ ...image, id: "new-upload" });
  render(<StudioBuilder slug="slideshow" notify={vi.fn()} onSaved={vi.fn()} />);
  fireEvent.click(
    await screen.findByRole("checkbox", { name: /Reference set/ }),
  );
  fireEvent.click(screen.getByRole("button", { name: "Save draft" }));
  await screen.findByText("Selected media changed");
  uploadState.onFiles?.([
    new File(["image"], "new.png", { type: "image/png" }),
  ]);
  expect(uploadState.upload).not.toHaveBeenCalled();
  expect(
    screen
      .getByRole("button", { name: "Upload test file" })
      .matches(":disabled"),
  ).toBe(true);
});

it.each([
  { slug: "slideshow", failed: "media" },
  { slug: "slideshow", failed: "sets" },
  { slug: "custom", failed: "media" },
])(
  "keeps uploaded $slug sources visible after an initial $failed list error and offers explicit retry",
  async ({ slug, failed }) => {
    configureBuilder();
    const original = request.getMockImplementation();
    if (!original) throw Error("Missing transport");
    let failedList = true;
    request.mockImplementation((path, init) => {
      if (path.includes(`/${failed}?`) && failedList)
        return Promise.reject(Error("Initial choices unavailable"));
      if (slug === "custom" && path.endsWith("/creatives"))
        return Promise.resolve({
          creative: {
            id: "custom-draft",
            version: 1,
            modeKey: "image",
            formatKey: "custom",
            title: "Custom draft",
          },
        });
      return original(path, init);
    });
    uploadState.upload.mockResolvedValue({ ...image, id: "visible-upload" });
    render(<StudioBuilder slug={slug} notify={vi.fn()} onSaved={vi.fn()} />);
    await screen.findByText("Initial choices unavailable");
    fireEvent.click(screen.getByRole("button", { name: "Upload test file" }));
    const source = await screen.findByRole(
      slug === "custom" ? "radio" : "checkbox",
      {
        name:
          slug === "custom"
            ? "Select image source version 2"
            : "Select media visible-upload version 2",
      },
    );
    expect(source).toHaveProperty("checked", true);
    fireEvent.click(screen.getByRole("button", { name: "Save draft" }));
    await waitFor(() =>
      expect(
        request.mock.calls.some(([path]) => path.endsWith("/variants")),
      ).toBe(true),
    );
    const variant = request.mock.calls.find(([path]) =>
      path.endsWith("/variants"),
    );
    expect(JSON.parse(String(variant?.[1]?.body)).input.media).toEqual([
      { assetId: "visible-upload", version: 2 },
    ]);
    expect(source).toHaveProperty("checked", true);
    expect(
      screen.getByRole("button", { name: "Retry media choices" }),
    ).toBeTruthy();
    failedList = false;
    fireEvent.click(
      screen.getByRole("button", { name: "Retry media choices" }),
    );
    await waitFor(() =>
      expect(screen.queryByText("Initial choices unavailable")).toBeNull(),
    );
    expect(
      screen.queryByRole("button", { name: "Retry media choices" }),
    ).toBeNull();
    if (slug === "custom")
      expect(
        screen.getByRole("radio", { name: "Select image source version 2" }),
      ).toHaveProperty("checked", false);
    else
      expect(
        screen.queryByRole("checkbox", {
          name: "Select media visible-upload version 2",
        }),
      ).toBeNull();
  },
);

it.each([true, false])(
  "opens the Videos draft with its own name and controls when available=%s",
  async (available) => {
    search.query = "tab=videos";
    request.mockReset();
    request.mockImplementation(async (path) => {
      if (path.endsWith("/capabilities"))
        return {
          capabilities: [
            {
              formatKey: "ai",
              modeKey: "ai:image",
              available: true,
              models: [{ id: "image", operation: "image" }],
            },
            {
              formatKey: "ai",
              modeKey: "ai:video",
              available,
              ...(available
                ? {
                    models: [
                      {
                        id: "replicate-video",
                        operation: "video",
                        label: "Configured video",
                      },
                    ],
                    options: ["durationSeconds", "language"],
                  }
                : {
                    reason: "Video generation is not configured.",
                    options: ["language"],
                  }),
            },
          ],
        };
      if (path.includes("/creative/media?")) return { media: [] };
      if (path.includes("/creative/sets?")) return { sets: [] };
      throw new Error("Unexpected builder request");
    });
    render(<StudioBuilder slug="ai" notify={vi.fn()} onSaved={vi.fn()} />);
    if (available) {
      await screen.findByText("Configured video");
      expect(screen.getByLabelText("Duration")).toBeTruthy();
      expect(screen.getByLabelText("Language")).toBeTruthy();
      expect(screen.queryByText("Aspect ratio")).toBeNull();
      expect(screen.queryByLabelText("Caption style")).toBeNull();
    } else {
      await screen.findByText("Video generation is not configured.");
      expect(screen.queryByLabelText("Duration")).toBeNull();
      expect(screen.queryByLabelText("Language")).toBeNull();
    }
    expect(
      (screen.getByLabelText("Draft title") as HTMLInputElement).value,
    ).toBe("Videos draft");
    expect(
      (
        screen.getByRole("button", {
          name: "Get current quote",
        }) as HTMLButtonElement
      ).disabled,
    ).toBe(true);
  },
);

it("quotes the language resolved at save and requires a fresh draft after an override", async () => {
  search.query = "tab=videos";
  request.mockReset();
  const saves: string[] = [];
  const quotes: string[] = [];
  const late = Promise.withResolvers<unknown>();
  request.mockImplementation(async (path, init) => {
    if (path.endsWith("/capabilities"))
      return {
        capabilities: [
          {
            formatKey: "ai",
            modeKey: "ai:video",
            available: true,
            models: [
              {
                id: "replicate-video",
                operation: "video",
                label: "Test video",
              },
            ],
            options: ["language"],
          },
        ],
      };
    if (path.includes("/media?")) return { media: [] };
    if (path.includes("/sets?")) return { sets: [] };
    const body = JSON.parse(String(init?.body));
    if (path.endsWith("/variants")) {
      saves.push(body.input.options.language);
      return {
        creative: body.creative
          ? { ...body.creative, id: "video", version: 1 }
          : undefined,
        variant: {
          id: "variant",
          input: {
            writingLanguage:
              body.language === "workspace"
                ? { code: "es", version: 7, source: "workspace" }
                : { code: body.language, source: "explicit" },
          },
        },
      };
    }
    if (path.endsWith("/quotes")) {
      quotes.push(body.options.language);
      if (quotes.length === 3) return late.promise;
      return {
        quoteId: "quote",
        price: { credits: 1 },
        expiresAt: "2032-01-01",
      };
    }
    throw new Error("Unexpected request");
  });
  render(<StudioBuilder slug="ai" notify={vi.fn()} onSaved={vi.fn()} />);
  await screen.findByText("Test video");
  fireEvent.change(screen.getByLabelText("Prompt"), {
    target: { value: "An announcement" },
  });
  fireEvent.click(screen.getByRole("button", { name: "Save draft" }));
  await screen.findByText("Saved language · Spanish (workspace default)");
  expect(saves).toEqual(["workspace"]);
  fireEvent.click(screen.getByRole("button", { name: "Get current quote" }));
  await screen.findByText("Server quote");
  expect(quotes).toEqual(["es"]);
  fireEvent.change(screen.getByLabelText("Language"), {
    target: { value: "de" },
  });
  expect(screen.queryByText("Server quote")).toBeNull();
  expect(
    screen.getByRole("button", { name: "Get current quote" }),
  ).toHaveProperty("disabled", true);
  fireEvent.click(screen.getByRole("button", { name: "Save draft" }));
  await screen.findByText("Saved language · German (this draft)");
  fireEvent.click(screen.getByRole("button", { name: "Get current quote" }));
  await screen.findByText("Server quote");
  expect(saves).toEqual(["workspace", "de"]);
  expect(quotes).toEqual(["es", "de"]);
  // Saving again can change the workspace default. A late quote for an
  // earlier variant may never be approved against the new draft.
  fireEvent.change(screen.getByLabelText("Language"), {
    target: { value: "workspace" },
  });
  fireEvent.click(screen.getByRole("button", { name: "Save draft" }));
  await screen.findByText("Saved language · Spanish (workspace default)");
  fireEvent.click(screen.getByRole("button", { name: "Get current quote" }));
  expect(quotes).toHaveLength(3);
  fireEvent.click(
    screen.getByRole("button", { name: "Save a new draft revision" }),
  );
  await waitFor(() => expect(saves).toHaveLength(4));
  await act(async () => {
    late.resolve({
      quoteId: "late",
      price: { credits: 2 },
      expiresAt: "2032-01-01",
    });
  });
  expect(screen.queryByText("Server quote")).toBeNull();
  expect(request.mock.calls.some(([path]) => path.includes("/jobs"))).toBe(
    false,
  );
});

type RecordedWrite = {
  path: string;
  body: Record<string, unknown>;
  init?: RequestInit;
};
function recordWrite(
  writes: RecordedWrite[],
  path: string,
  init?: RequestInit,
) {
  writes.push({
    path,
    body: JSON.parse(String(init?.body)) as Record<string, unknown>,
    init,
  });
}
const slideshowFrame = {
  id: "slide-a",
  version: 5,
  mediaType: "image",
  status: "ready",
  mimeType: "image/png",
  bytes: 2048,
};
const slideshowSet = {
  id: "set-slide",
  name: "Opening frames",
  version: 2,
  mediaType: "image",
  members: [
    { mediaId: "slide-a", mediaVersion: 5, position: 0 },
    { mediaId: "slide-b", mediaVersion: 1, position: 1 },
  ],
};
function configureSlideshowRenderer(
  writes: RecordedWrite[] = [],
  model = "slideshow-renderer",
) {
  request.mockReset();
  request.mockImplementation(async (path, init) => {
    if (path.endsWith("/creative/capabilities"))
      return {
        capabilities: [
          {
            formatKey: "slideshow",
            modeKey: "video",
            available: true,
            models: [
              {
                id: "decoy-renderer",
                label: "Decoy video renderer",
                operation: "video",
              },
            ],
            options: ["durationSeconds", "mentionBrand"],
          },
          {
            formatKey: "slideshow",
            modeKey: "slideshow",
            available: true,
            models: [
              {
                id: model,
                label: "Configured slideshow renderer",
                operation: "video",
              },
            ],
            options: ["language", "captionStyle"],
          },
        ],
      };
    if (path.includes("/creative/media?")) return { media: [slideshowFrame] };
    if (path.includes("/creative/sets?")) return { sets: [slideshowSet] };
    if (path.endsWith("/creative/variants")) {
      recordWrite(writes, path, init);
      const body = JSON.parse(String(init?.body));
      return {
        creative: { ...body.creative, id: "slide-draft", version: 1 },
        variant: {
          id: "slide-variant",
          creativeId: "slide-draft",
          inputHash: "slide-hash",
        },
      };
    }
    if (path.endsWith("/creative/quotes")) {
      recordWrite(writes, path, init);
      return {
        quoteId: "8a1c1f5e-6b1a-4c3b-9d1e-2f3a4b5c6d7e",
        price: { kind: "included", action: "creative.video", units: "1" },
        expiresAt: "2032-01-01T00:00:00.000Z",
        inputHash: "slide-hash",
      };
    }
    if (path.endsWith("/creative/jobs")) {
      recordWrite(writes, path, init);
      return { jobId: "job-slide", state: "queued" };
    }
    throw new Error(`Unexpected slideshow request ${path}`);
  });
  return writes;
}

it("drives slideshow controls from the matching capability row, keeps source order and waits for approval", async () => {
  const writes = configureSlideshowRenderer();
  render(<StudioBuilder slug="slideshow" notify={vi.fn()} onSaved={vi.fn()} />);
  await screen.findByText("Configured slideshow renderer");
  expect(screen.queryByText("Decoy video renderer")).toBeNull();
  expect(screen.getByLabelText("Caption style")).toBeTruthy();
  expect(screen.queryByLabelText("Duration")).toBeNull();
  expect(screen.queryByText("Mention brand")).toBeNull();
  fireEvent.click(
    await screen.findByRole("checkbox", { name: /Opening frames/ }),
  );
  fireEvent.change(screen.getByLabelText("Script or prompt"), {
    target: { value: "Frame one then frame two" },
  });
  fireEvent.click(screen.getByRole("button", { name: "Save draft" }));
  await screen.findByRole("button", { name: "Save a new draft revision" });
  expect(
    writes.find((write) => write.path.endsWith("/variants"))?.body,
  ).toMatchObject({
    input: {
      formatKey: "slideshow",
      modeKey: "slideshow",
      prompt: "Frame one then frame two",
      options: { captionStyle: "Classic" },
      media: [],
      sets: [
        {
          setId: "set-slide",
          version: 2,
          members: [
            { assetId: "slide-a", version: 5 },
            { assetId: "slide-b", version: 1 },
          ],
        },
      ],
    },
  });
  await waitFor(() =>
    expect(
      (
        screen.getByRole("button", {
          name: "Get current quote",
        }) as HTMLButtonElement
      ).disabled,
    ).toBe(false),
  );
  fireEvent.click(screen.getByRole("button", { name: "Get current quote" }));
  await screen.findByText("Server quote");
  expect(
    writes.find((write) => write.path.endsWith("/quotes"))?.body,
  ).toMatchObject({
    operation: "video",
    model: "slideshow-renderer",
    formatKey: "slideshow",
    modeKey: "slideshow",
    creativeId: "slide-draft",
    variantId: "slide-variant",
    options: { captionStyle: "Classic" },
    sets: [
      {
        setId: "set-slide",
        version: 2,
        members: [
          { assetId: "slide-a", version: 5 },
          { assetId: "slide-b", version: 1 },
        ],
      },
    ],
  });
  expect(writes.some((write) => write.path.endsWith("/creative/jobs"))).toBe(
    false,
  );
  fireEvent.click(screen.getByRole("button", { name: /Approve and generate/ }));
  await waitFor(() =>
    expect(writes.some((write) => write.path.endsWith("/creative/jobs"))).toBe(
      true,
    ),
  );
  const job = writes.find((write) => write.path.endsWith("/creative/jobs"));
  expect(job?.body).toEqual({
    quoteId: "8a1c1f5e-6b1a-4c3b-9d1e-2f3a4b5c6d7e",
    approved: true,
  });
  const idempotencyKey = new Headers(job?.init?.headers).get("Idempotency-Key");
  expect(idempotencyKey?.length).toBeGreaterThanOrEqual(8);
  expect(await screen.findByText("Job job-slide")).toBeTruthy();
});

it.each(["workspace", "model"])(
  "clears selections, the saved variant and quote when the %s changes",
  async (change) => {
    configureSlideshowRenderer();
    const view = render(
      <StudioBuilder slug="slideshow" notify={vi.fn()} onSaved={vi.fn()} />,
    );
    fireEvent.click(
      await screen.findByRole("checkbox", { name: /Opening frames/ }),
    );
    fireEvent.change(screen.getByLabelText("Script or prompt"), {
      target: { value: "Keep the order" },
    });
    fireEvent.click(screen.getByRole("button", { name: "Save draft" }));
    await screen.findByRole("button", { name: "Save a new draft revision" });
    await waitFor(() =>
      expect(
        (
          screen.getByRole("button", {
            name: "Get current quote",
          }) as HTMLButtonElement
        ).disabled,
      ).toBe(false),
    );
    fireEvent.click(screen.getByRole("button", { name: "Get current quote" }));
    await screen.findByText("Server quote");
    expect(
      screen.getByRole("checkbox", { name: /Opening frames/ }),
    ).toHaveProperty("checked", true);

    if (change === "model") {
      configureSlideshowRenderer([], "replacement-renderer");
      client.current = { ...api };
    } else
      workspaceState.snapshot = {
        ...workspaceState.snapshot,
        id: "second-workspace",
        generation: 2,
      };
    view.rerender(
      <StudioBuilder slug="slideshow" notify={vi.fn()} onSaved={vi.fn()} />,
    );

    if (change === "model")
      await screen.findByText(
        "Renderer changed. Review your inputs and save again.",
      );
    await waitFor(() => expect(screen.queryByText("Server quote")).toBeNull());
    const set = await screen.findByRole("checkbox", { name: /Opening frames/ });
    expect(set).toHaveProperty("checked", false);
    expect(
      screen.queryByRole("button", { name: "Save a new draft revision" }),
    ).toBeNull();
    expect(screen.getByRole("button", { name: "Save draft" })).toBeTruthy();
    expect(
      (
        screen.getByRole("button", {
          name: "Get current quote",
        }) as HTMLButtonElement
      ).disabled,
    ).toBe(true);
  },
);

it("clears the image draft and its quote when the AI mode switches to videos", async () => {
  search.query = "tab=images";
  const writes: RecordedWrite[] = [];
  request.mockReset();
  request.mockImplementation(async (path, init) => {
    if (path.endsWith("/creative/capabilities"))
      return {
        capabilities: [
          {
            formatKey: "ai",
            modeKey: "ai:image",
            available: true,
            models: [
              {
                id: "image-model",
                label: "Configured image",
                operation: "image",
              },
            ],
            options: ["aspectRatio"],
          },
          {
            formatKey: "ai",
            modeKey: "ai:video",
            available: true,
            models: [
              {
                id: "video-model",
                label: "Configured video",
                operation: "video",
              },
            ],
            options: ["durationSeconds", "language"],
          },
        ],
      };
    if (path.includes("/creative/media?")) return { media: [image] };
    if (path.includes("/creative/sets?")) return { sets: [] };
    if (path.endsWith("/creative/variants")) {
      recordWrite(writes, path, init);
      const body = JSON.parse(String(init?.body));
      return {
        creative: { ...body.creative, id: "image-draft", version: 1 },
        variant: {
          id: "image-variant",
          creativeId: "image-draft",
          inputHash: "image-hash",
        },
      };
    }
    if (path.endsWith("/creative/quotes")) {
      recordWrite(writes, path, init);
      return {
        quoteId: "5b2d3c4e-1111-4222-8333-444455556666",
        price: { credits: 2 },
        expiresAt: "2032-01-01T00:00:00.000Z",
        inputHash: "image-hash",
      };
    }
    throw new Error(`Unexpected AI request ${path}`);
  });
  const view = render(
    <StudioBuilder slug="ai" notify={vi.fn()} onSaved={vi.fn()} />,
  );
  await screen.findByText("Configured image");
  fireEvent.change(screen.getByLabelText("Prompt"), {
    target: { value: "A still frame" },
  });
  fireEvent.click(screen.getByRole("button", { name: "Save draft" }));
  await screen.findByRole("button", { name: "Save a new draft revision" });
  await waitFor(() =>
    expect(
      (
        screen.getByRole("button", {
          name: "Get current quote",
        }) as HTMLButtonElement
      ).disabled,
    ).toBe(false),
  );
  fireEvent.click(screen.getByRole("button", { name: "Get current quote" }));
  await screen.findByText("Server quote");

  search.query = "tab=videos";
  view.rerender(<StudioBuilder slug="ai" notify={vi.fn()} onSaved={vi.fn()} />);
  await screen.findByText("Configured video");
  expect(screen.queryByText("Server quote")).toBeNull();
  expect((screen.getByLabelText("Draft title") as HTMLInputElement).value).toBe(
    "Videos draft",
  );
  expect((screen.getByLabelText("Prompt") as HTMLTextAreaElement).value).toBe(
    "",
  );
  expect(screen.getByLabelText("Duration")).toBeTruthy();
  expect(screen.getByLabelText("Language")).toBeTruthy();
  expect(
    screen.queryByRole("button", { name: "Save a new draft revision" }),
  ).toBeNull();
  expect(
    (
      screen.getByRole("button", {
        name: "Get current quote",
      }) as HTMLButtonElement
    ).disabled,
  ).toBe(true);
});

it("keeps a static Wall of Text mode unavailable with its server reason and saves the image draft", async () => {
  const writes: RecordedWrite[] = [];
  const reason = "Static image rendering is not configured for this workspace.";
  request.mockReset();
  request.mockImplementation(async (path, init) => {
    if (path.endsWith("/creative/capabilities"))
      return {
        capabilities: [
          {
            formatKey: "wall-of-text",
            modeKey: "image",
            available: false,
            reason,
            models: [],
            options: [],
          },
        ],
      };
    if (path.includes("/creative/media?")) return { media: [] };
    if (path.includes("/creative/sets?")) return { sets: [] };
    if (path.endsWith("/creative/variants")) {
      recordWrite(writes, path, init);
      const body = JSON.parse(String(init?.body));
      return {
        creative: { ...body.creative, id: "static-draft", version: 1 },
        variant: { id: "static-variant" },
      };
    }
    throw new Error(`Unexpected Wall of Text request ${path}`);
  });
  render(
    <StudioBuilder slug="wall-of-text" notify={vi.fn()} onSaved={vi.fn()} />,
  );
  await screen.findByText(reason);
  expect(screen.queryByLabelText("Caption style")).toBeNull();
  expect(screen.queryByLabelText("Duration")).toBeNull();
  expect(screen.queryByText("Mention brand")).toBeNull();
  fireEvent.change(screen.getByLabelText("Script or prompt"), {
    target: { value: "One clear statement" },
  });
  fireEvent.click(screen.getByRole("button", { name: "Save draft" }));
  await screen.findByRole("button", { name: "Save a new draft revision" });
  expect(writes[0]?.body).toMatchObject({
    creative: {
      title: "Wall of Text draft",
      formatKey: "wall-of-text",
      modeKey: "image",
      origin: { source: "studio" },
    },
    input: {
      formatKey: "wall-of-text",
      modeKey: "image",
      prompt: "One clear statement",
      options: {},
      media: [],
      sets: [],
    },
  });
  expect(
    (
      screen.getByRole("button", {
        name: "Get current quote",
      }) as HTMLButtonElement
    ).disabled,
  ).toBe(true);
  expect(screen.queryByText("Server quote")).toBeNull();
  expect(screen.queryByText("Job undefined")).toBeNull();
  expect(
    writes.some(
      (write) =>
        write.path.endsWith("/quotes") || write.path.endsWith("/creative/jobs"),
    ),
  ).toBe(false);
});

it("keeps an unavailable clip disabled even when another mode of the same format is available", async () => {
  const writes: RecordedWrite[] = [];
  const reason = "Video stitching is not configured for this workspace.";
  request.mockReset();
  request.mockImplementation(async (path, init) => {
    if (path.endsWith("/creative/capabilities"))
      return {
        capabilities: [
          {
            formatKey: "video-hook-and-demo",
            modeKey: "slideshow",
            available: true,
            models: [
              {
                id: "other-mode-renderer",
                label: "Other mode renderer",
                operation: "image",
              },
            ],
            options: ["captionStyle", "durationSeconds"],
          },
          {
            formatKey: "video-hook-and-demo",
            modeKey: "video",
            available: false,
            reason,
            models: [],
            options: [],
          },
        ],
      };
    if (path.includes("/creative/media?")) return { media: [] };
    if (path.includes("/creative/sets?")) return { sets: [] };
    if (path.endsWith("/creative/variants")) {
      recordWrite(writes, path, init);
      const body = JSON.parse(String(init?.body));
      return {
        creative: { ...body.creative, id: "clip-draft", version: 1 },
        variant: { id: "clip-variant" },
      };
    }
    throw new Error(`Unexpected clip request ${path}`);
  });
  render(
    <StudioBuilder
      slug="video-hook-and-demo"
      notify={vi.fn()}
      onSaved={vi.fn()}
    />,
  );
  await screen.findByText(reason);
  expect(screen.queryByText("Other mode renderer")).toBeNull();
  expect(screen.queryByLabelText("Caption style")).toBeNull();
  expect(screen.queryByLabelText("Duration")).toBeNull();
  fireEvent.change(screen.getByLabelText("Script or prompt"), {
    target: { value: "Hook then demo" },
  });
  fireEvent.click(screen.getByRole("button", { name: "Save draft" }));
  await screen.findByRole("button", { name: "Save a new draft revision" });
  expect(writes[0]?.body).toMatchObject({
    input: {
      formatKey: "video-hook-and-demo",
      modeKey: "video",
      prompt: "Hook then demo",
      options: {},
      media: [],
      sets: [],
    },
  });
  expect(
    (
      screen.getByRole("button", {
        name: "Get current quote",
      }) as HTMLButtonElement
    ).disabled,
  ).toBe(true);
  expect(screen.getByText(/^No generation job/)).toBeTruthy();
  expect(
    writes.some(
      (write) =>
        write.path.endsWith("/quotes") || write.path.endsWith("/creative/jobs"),
    ),
  ).toBe(false);
});

it("never promotes a mode when the capability lookup fails", async () => {
  const writes: RecordedWrite[] = [];
  request.mockReset();
  request.mockImplementation(async (path, init) => {
    if (path.endsWith("/creative/capabilities"))
      throw new ApiError(
        "PROVIDER_UNAVAILABLE",
        "Capability lookup failed.",
        503,
      );
    if (path.includes("/creative/media?")) return { media: [] };
    if (path.includes("/creative/sets?")) return { sets: [] };
    if (path.endsWith("/creative/variants")) {
      recordWrite(writes, path, init);
      const body = JSON.parse(String(init?.body));
      return {
        creative: { ...body.creative, id: "unavailable-draft", version: 1 },
        variant: { id: "unavailable-variant" },
      };
    }
    throw new Error(`Unexpected unavailable request ${path}`);
  });
  render(<StudioBuilder slug="slideshow" notify={vi.fn()} onSaved={vi.fn()} />);
  await screen.findByText(
    "Generation availability is unavailable. Capability lookup failed.",
  );
  fireEvent.change(screen.getByLabelText("Script or prompt"), {
    target: { value: "Still saveable" },
  });
  fireEvent.click(screen.getByRole("button", { name: "Save draft" }));
  await screen.findByRole("button", { name: "Save a new draft revision" });
  expect(
    (
      screen.getByRole("button", {
        name: "Get current quote",
      }) as HTMLButtonElement
    ).disabled,
  ).toBe(true);
  fireEvent.click(screen.getByRole("button", { name: "Get current quote" }));
  expect(screen.queryByText("Server quote")).toBeNull();
  expect(
    writes.some(
      (write) =>
        write.path.endsWith("/quotes") || write.path.endsWith("/creative/jobs"),
    ),
  ).toBe(false);
});
