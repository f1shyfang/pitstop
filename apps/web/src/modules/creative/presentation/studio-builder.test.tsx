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

const scopeState = vi.hoisted(() => ({
  actorId: "actor",
  id: "workspace",
  generation: 1,
  sessionId: "checked-session",
}));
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
    sessionId: scopeState.sessionId,
  }),
}));
const navigation = vi.hoisted(() => ({ query: "" }));
vi.mock("next/navigation", () => ({
  useSearchParams: () => new URLSearchParams(navigation.query),
}));
vi.mock("@/modules/creative/client/workspace-client", () => ({
  useWorkspace: () => ({
    status: "ready",
    id: scopeState.id,
    actorId: scopeState.actorId,
    generation: scopeState.generation,
  }),
  useWorkspaceApi: () => api,
  workspaceScopeKey: () => JSON.stringify(scopeState),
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
  PageHeader: ({
    title,
    description,
  }: {
    title: string;
    description?: string;
  }) => (
    <>
      <h1>{title}</h1>
      <p>{description}</p>
    </>
  ),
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
  navigation.query = "";
  cleanup();
  Object.assign(scopeState, {
    actorId: "actor",
    id: "workspace",
    generation: 1,
    sessionId: "checked-session",
  });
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
    if (path.endsWith("/preferences"))
      return { workspace: { language: "English", version: 1 } };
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
    if (path.endsWith("/creatives")) return { creative: { id: "saved" } };
    if (path.endsWith("/variants")) return { variant: { id: "variant" } };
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

it.each([
  {
    query: "",
    name: "Images",
    mode: "ai:image",
    description: /approved Brand image/,
  },
  {
    query: "tab=images",
    name: "Images",
    mode: "ai:image",
    description: /approved Brand image/,
  },
  {
    query: "tab=videos",
    name: "Videos",
    mode: "ai:video",
    description: /short clip with a text prompt/,
  },
])(
  "keeps the AI title, guidance and saved inputs aligned for $query",
  async ({ query, name, mode, description }) => {
    navigation.query = query;
    request.mockReset();
    request.mockImplementation(async (path, init) => {
      if (path.endsWith("/preferences"))
        return { workspace: { language: "English", version: 1 } };
      if (path.endsWith("/capabilities"))
        return {
          capabilities: [
            {
              formatKey: "ai",
              modeKey: mode,
              available: false,
              reason: "Unavailable for testing.",
            },
          ],
        };
      if (path.includes("/creative/media?")) return { media: [] };
      if (path.includes("/creative/sets?")) return { sets: [] };
      if (path.endsWith("/creative/creatives") && init?.method === "POST")
        return {
          creative: {
            ...JSON.parse(String(init.body)),
            id: "ai-draft",
            version: 1,
          },
        };
      if (path.endsWith("/ai-draft/variants") && init?.method === "POST")
        return {
          variant: {
            id: "ai-variant",
            creativeId: "ai-draft",
            inputHash: "draft-hash",
          },
        };
      throw Error(`Unexpected AI Studio request: ${path}`);
    });
    const onSaved = vi.fn();
    render(<StudioBuilder slug="ai" notify={vi.fn()} onSaved={onSaved} />);
    await screen.findByText("Unavailable for testing.");
    expect
      .soft((screen.getByLabelText("Draft title") as HTMLInputElement).value)
      .toBe(`${name} draft`);
    expect.soft(screen.queryByText(description)).toBeTruthy();
    fireEvent.change(screen.getByLabelText("Prompt"), {
      target: { value: "A quiet sunrise" },
    });
    fireEvent.click(screen.getByRole("button", { name: "Save draft" }));
    await waitFor(() => expect(onSaved).toHaveBeenCalledTimes(1));
    const writes = request.mock.calls
      .filter(([, init]) => init?.method === "POST")
      .map(([, init]) => JSON.parse(String(init?.body)));
    expect(writes).toEqual([
      expect.objectContaining({
        title: `${name} draft`,
        formatKey: "ai",
        modeKey: mode,
      }),
      expect.objectContaining({
        input: expect.objectContaining({
          formatKey: "ai",
          modeKey: mode,
          prompt: "A quiet sunrise",
        }),
      }),
    ]);
  },
);

it("saves Wall of Text as an image draft while its static renderer remains unavailable", async () => {
  request.mockReset();
  request.mockImplementation(async (path, init) => {
    if (path.endsWith("/preferences"))
      return { workspace: { language: "English", version: 1 } };
    if (path.endsWith("/creative/capabilities")) return { capabilities: [] };
    if (path.includes("/creative/media?")) return { media: [] };
    if (path.includes("/creative/sets?")) return { sets: [] };
    if (path.endsWith("/creative/creatives") && init?.method === "POST")
      return {
        creative: {
          ...JSON.parse(String(init.body)),
          id: "saved-wall",
          version: 1,
        },
      };
    if (
      path.endsWith("/creative/creatives/saved-wall/variants") &&
      init?.method === "POST"
    )
      return {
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
      title: "Wall of Text draft",
      formatKey: "wall-of-text",
      modeKey: "image",
      origin: { source: "studio" },
    },
    {
      input: {
        formatKey: "wall-of-text",
        modeKey: "image",
        prompt: "A clear statement",
        options: {},
        media: [],
        sets: [],
      },
      script: "A clear statement",
      languagePreference: { language: "en", version: 1 },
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
    if (path.endsWith("/preferences"))
      return { workspace: { language: "English", version: 1 } };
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
    if (path.endsWith("/creatives"))
      return {
        creative: {
          id: "draft",
          title: JSON.parse(String(init?.body)).title,
          version: 1,
        },
      };
    if (init?.method === "PATCH" && titleConflict)
      throw new ApiError("CONFLICT", "Title changed", 409);
    if (path.endsWith("/variants")) {
      if (variantConflict && ++variantWrites === 1)
        throw new ApiError("CONFLICT", "Selected media changed", 409);
      return { variant: { id: "variant" } };
    }
    throw Error(`Unexpected ${path}`);
  });
}
it("offers explicit choice reload only after a linked variant conflict and retains text inputs", async () => {
  configureBuilder({ variantConflict: true });
  render(<StudioBuilder slug="slideshow" notify={vi.fn()} onSaved={vi.fn()} />);
  fireEvent.click(
    await screen.findByRole("checkbox", { name: /Reference set/ }),
  );
  fireEvent.change(screen.getByLabelText("Draft title"), {
    target: { value: "Retained title" },
  });
  fireEvent.change(screen.getByLabelText("Language"), {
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
  expect(JSON.parse(String(variants()[1][1]?.body))).toMatchObject({
    input: {
      prompt: "Retained prompt",
      options: { language: "es", captionStyle: "Outline" },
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

it.each(["media", "set"] as const)(
  "retains selected video %s in a draft but prevents a prompt-only quote until explicitly removed",
  async (kind) => {
    navigation.query = "tab=videos";
    request.mockReset();
    request.mockImplementation(async (path, init) => {
      if (path.endsWith("/preferences"))
        return { workspace: { language: "English", version: 1 } };
      if (path.endsWith("/capabilities"))
        return {
          capabilities: [
            {
              formatKey: "ai",
              modeKey: "ai:video",
              available: true,
              models: [{ key: "replicate-video", operation: "video" }],
              options: [],
            },
          ],
        };
      if (path.includes("/media?")) return { media: [image] };
      if (path.includes("/sets?")) return { sets: [referenceSet] };
      if (path.endsWith("/creatives"))
        return {
          creative: {
            id: "draft",
            version: 1,
            title: JSON.parse(String(init?.body)).title,
          },
        };
      if (path.endsWith("/variants")) return { variant: { id: "variant" } };
      if (path.endsWith("/quotes"))
        return {
          quoteId: "quote",
          price: {},
          expiresAt: "2027-01-01T00:00:00Z",
        };
      throw Error(`Unexpected ${path} ${init?.method}`);
    });
    render(<StudioBuilder slug="ai" notify={vi.fn()} onSaved={vi.fn()} />);
    const choice = await screen.findByRole("checkbox", {
      name: kind === "media" ? /Select media/ : /Reference set/,
    });
    fireEvent.click(choice);
    fireEvent.change(screen.getByLabelText("Prompt"), {
      target: { value: "Animate this exact reference" },
    });
    fireEvent.click(screen.getByRole("button", { name: "Save draft" }));
    await screen.findByRole("button", { name: "Save a new draft revision" });
    const write = request.mock.calls.find(([path]) =>
      path.endsWith("/variants"),
    );
    expect(JSON.parse(String(write?.[1]?.body)).input).toMatchObject(
      kind === "media"
        ? { media: [{ assetId: image.id, version: 2 }] }
        : {
            sets: [
              {
                setId: referenceSet.id,
                version: 3,
                members: [{ assetId: image.id, version: 2 }],
              },
            ],
          },
    );
    expect(
      (
        screen.getByRole("button", {
          name: "Get current quote",
        }) as HTMLButtonElement
      ).disabled,
    ).toBe(true);
    expect(
      screen.getByText(/Video generation cannot use selected media or sets/),
    ).toBeTruthy();
    expect((choice as HTMLInputElement).checked).toBe(true);
    expect(
      request.mock.calls.some(([path]) => /\/(quotes|jobs)$/.test(path)),
    ).toBe(false);
    fireEvent.click(choice);
    fireEvent.click(screen.getByRole("button", { name: "Save draft" }));
    await waitFor(() =>
      expect(
        request.mock.calls.filter(([path]) => path.endsWith("/variants")),
      ).toHaveLength(2),
    );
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
    await waitFor(() =>
      expect(
        request.mock.calls.some(([path]) => path.endsWith("/quotes")),
      ).toBe(true),
    );
    expect(
      JSON.parse(
        String(
          request.mock.calls.find(([path]) => path.endsWith("/quotes"))?.[1]
            ?.body,
        ),
      ),
    ).toMatchObject({ operation: "video", media: [], sets: [] });
  },
);

function languageTransport(language = "Spanish", version = 3) {
  configureBuilder();
  const original = request.getMockImplementation();
  if (!original) throw Error("Missing transport");
  request.mockImplementation((path, init) =>
    path.endsWith("/preferences")
      ? Promise.resolve({ workspace: { language, version } })
      : original(path, init),
  );
}
const variantBodies = () =>
  request.mock.calls
    .filter(([path]) => path.endsWith("/variants"))
    .map(([, init]) => JSON.parse(String(init?.body)));
it("inherits the workspace writing language with its exact version while generation is unavailable", async () => {
  languageTransport();
  render(<StudioBuilder slug="slideshow" notify={vi.fn()} onSaved={vi.fn()} />);
  await screen.findByText("Workspace default Spanish");
  fireEvent.click(screen.getByRole("button", { name: "Save draft" }));
  await waitFor(() => expect(variantBodies()).toHaveLength(1));
  expect(variantBodies()[0]).toMatchObject({
    languagePreference: { version: 3, language: "es" },
    input: { options: { language: "es" } },
  });
  expect(variantBodies()[0]).not.toHaveProperty("language");
});
it("requires a deliberate supported choice for an unsupported default", async () => {
  languageTransport("Japanese");
  render(<StudioBuilder slug="slideshow" notify={vi.fn()} onSaved={vi.fn()} />);
  await screen.findByText(/Choose a supported writing language/);
  expect(screen.getByRole("button", { name: "Save draft" })).toHaveProperty(
    "disabled",
    true,
  );
  fireEvent.change(screen.getByLabelText("Language"), {
    target: { value: "de" },
  });
  fireEvent.click(screen.getByRole("button", { name: "Save draft" }));
  await waitFor(() => expect(variantBodies()).toHaveLength(1));
  expect(variantBodies()[0]).toMatchObject({ language: "de" });
  expect(variantBodies()[0]).not.toHaveProperty("languagePreference");
});
it("reloads and reviews a rejected inherited version without writing or losing edited text", async () => {
  languageTransport();
  const original = request.getMockImplementation();
  if (!original) throw Error("Missing transport");
  let conflict = true;
  request.mockImplementation((path, init) => {
    if (path.endsWith("/preferences") && !conflict)
      return Promise.resolve({ workspace: { language: "French", version: 4 } });
    if (path.endsWith("/variants") && conflict) {
      conflict = false;
      return Promise.reject(
        new ApiError("CONFLICT", "Workspace writing language changed.", 409),
      );
    }
    return original(path, init);
  });
  render(<StudioBuilder slug="slideshow" notify={vi.fn()} onSaved={vi.fn()} />);
  await screen.findByText("Workspace default Spanish");
  fireEvent.change(screen.getByLabelText("Script or prompt"), {
    target: { value: "Keep this script" },
  });
  fireEvent.click(screen.getByRole("button", { name: "Save draft" }));
  await screen.findByText("Workspace writing language changed.");
  fireEvent.click(
    screen.getByRole("button", { name: "Reload writing language" }),
  );
  await screen.findByRole("button", { name: "Use current workspace default" });
  expect(variantBodies()).toHaveLength(1);
  expect(screen.getByLabelText("Script or prompt")).toHaveProperty(
    "value",
    "Keep this script",
  );
  fireEvent.click(
    screen.getByRole("button", { name: "Use current workspace default" }),
  );
  fireEvent.click(screen.getByRole("button", { name: "Save draft" }));
  await waitFor(() => expect(variantBodies()).toHaveLength(2));
  expect(variantBodies()[1].languagePreference).toEqual({
    language: "fr",
    version: 4,
  });
});

async function heldLanguageConflict() {
  languageTransport();
  const original = request.getMockImplementation();
  if (!original) throw Error("Missing transport");
  let reject!: (failure: unknown) => void;
  let submitted = false;
  let current = { language: "Spanish", version: 3 };
  request.mockImplementation((path, init) => {
    if (path.endsWith("/preferences"))
      return Promise.resolve({ workspace: current });
    if (path.endsWith("/variants") && !submitted) {
      submitted = true;
      return new Promise((_, fail) => {
        reject = fail;
      });
    }
    return original(path, init);
  });
  const view = render(
    <StudioBuilder slug="slideshow" notify={vi.fn()} onSaved={vi.fn()} />,
  );
  await screen.findByText("Workspace default Spanish");
  fireEvent.click(screen.getByRole("button", { name: "Save draft" }));
  await waitFor(() => expect(reject).toBeTypeOf("function"));
  return {
    view,
    fail: () =>
      act(async () => {
        reject(
          new ApiError("CONFLICT", "Workspace writing language changed.", 409),
        );
      }),
    readFrench: () => {
      current = { language: "French", version: 4 };
    },
  };
}

it.each(["prompt", "language"])(
  "remembers a rejected workspace default across an in-flight %s edit",
  async (edit) => {
    const { fail } = await heldLanguageConflict();
    if (edit === "prompt")
      fireEvent.change(screen.getByLabelText("Script or prompt"), {
        target: { value: "Edited while saving" },
      });
    else
      fireEvent.change(screen.getByLabelText("Language"), {
        target: { value: "de" },
      });
    await fail();
    const button = screen.getByRole("button", { name: "Save draft" });
    if (edit === "language") {
      expect(screen.getByLabelText("Language")).toHaveProperty("value", "de");
      expect(button).toHaveProperty("disabled", false);
      fireEvent.change(screen.getByLabelText("Language"), {
        target: { value: "workspace" },
      });
    } else
      expect(screen.getByLabelText("Script or prompt")).toHaveProperty(
        "value",
        "Edited while saving",
      );
    expect(button).toHaveProperty("disabled", true);
    expect(
      screen.getByRole("button", { name: "Reload writing language" }),
    ).toBeTruthy();
    fireEvent.click(button);
    expect(variantBodies()).toHaveLength(1);
  },
);

it("keeps a rejected default blocked through a stale reread and never offers its confirmation for an override", async () => {
  const { fail, readFrench } = await heldLanguageConflict();
  await fail();
  const reload = () =>
    fireEvent.click(
      screen.getByRole("button", { name: "Reload writing language" }),
    );
  reload();
  await screen.findByText("Workspace default Spanish");
  expect(
    screen.queryByRole("button", { name: "Use current workspace default" }),
  ).toBeNull();
  expect(screen.getByRole("button", { name: "Save draft" })).toHaveProperty(
    "disabled",
    true,
  );
  readFrench();
  reload();
  await screen.findByText("Workspace default French");
  expect(
    screen.getByRole("button", { name: "Use current workspace default" }),
  ).toBeTruthy();
  fireEvent.change(screen.getByLabelText("Language"), {
    target: { value: "de" },
  });
  expect(
    screen.queryByRole("button", { name: "Use current workspace default" }),
  ).toBeNull();
  fireEvent.click(screen.getByRole("button", { name: "Save draft" }));
  await waitFor(() => expect(variantBodies()).toHaveLength(2));
  expect(variantBodies()[1]).toMatchObject({
    language: "de",
    input: { options: { language: "de" } },
  });
  expect(variantBodies()[1]).not.toHaveProperty("languagePreference");
});

it("ignores a previous actor's late language rejection", async () => {
  const { view, fail, readFrench } = await heldLanguageConflict();
  readFrench();
  scopeState.actorId = "new-actor";
  view.rerender(
    <StudioBuilder slug="slideshow" notify={vi.fn()} onSaved={vi.fn()} />,
  );
  await screen.findByText("Workspace default French");
  await fail();
  expect(screen.queryByText("Workspace writing language changed.")).toBeNull();
  expect(
    screen.queryByRole("button", { name: "Reload writing language" }),
  ).toBeNull();
  expect(screen.getByRole("button", { name: "Save draft" })).toHaveProperty(
    "disabled",
    false,
  );
});

it("offers read retry without writing and preserves a deliberate override and edited prompt", async () => {
  languageTransport();
  const original = request.getMockImplementation();
  if (!original) throw Error("Missing transport");
  let failed = true;
  request.mockImplementation((path, init) =>
    path.endsWith("/preferences") && failed
      ? Promise.reject(Error("Preferences unavailable"))
      : original(path, init),
  );
  render(<StudioBuilder slug="slideshow" notify={vi.fn()} onSaved={vi.fn()} />);
  await screen.findByText("Preferences unavailable");
  fireEvent.change(screen.getByLabelText("Language"), {
    target: { value: "fr" },
  });
  fireEvent.change(screen.getByLabelText("Script or prompt"), {
    target: { value: "Keep my edit" },
  });
  failed = false;
  fireEvent.click(
    screen.getByRole("button", { name: "Reload writing language" }),
  );
  await screen.findByText("Workspace default Spanish");
  expect(screen.getByLabelText("Language")).toHaveProperty("value", "fr");
  expect(screen.getByLabelText("Script or prompt")).toHaveProperty(
    "value",
    "Keep my edit",
  );
  expect(request.mock.calls.some(([, init]) => init?.method === "POST")).toBe(
    false,
  );
  fireEvent.click(screen.getByRole("button", { name: "Save draft" }));
  await waitFor(() => expect(variantBodies()).toHaveLength(1));
  expect(variantBodies()[0]).toMatchObject({ language: "fr" });
});
it.each(["actorId", "id", "generation", "sessionId"] as const)(
  "discards late writing language reads after %s changes",
  async (field) => {
    languageTransport();
    const original = request.getMockImplementation();
    if (!original) throw Error("Missing transport");
    let finish!: (value: unknown) => void;
    let reads = 0;
    request.mockImplementation((path, init) =>
      path.endsWith("/preferences") && ++reads === 1
        ? new Promise((resolve) => {
            finish = resolve;
          })
        : original(path, init),
    );
    const view = render(
      <StudioBuilder slug="slideshow" notify={vi.fn()} onSaved={vi.fn()} />,
    );
    await waitFor(() => expect(finish).toBeTypeOf("function"));
    if (field === "generation") scopeState.generation++;
    else scopeState[field] = "changed";
    view.rerender(
      <StudioBuilder slug="slideshow" notify={vi.fn()} onSaved={vi.fn()} />,
    );
    await screen.findByText("Workspace default Spanish");
    await act(async () =>
      finish({ workspace: { language: "German", version: 99 } }),
    );
    expect(screen.queryByText("Workspace default German")).toBeNull();
  },
);
it("omits writing language for AI image drafts", async () => {
  configureBuilder();
  render(<StudioBuilder slug="ai" notify={vi.fn()} onSaved={vi.fn()} />);
  await screen.findByRole("button", { name: "Save draft" });
  await waitFor(() =>
    expect(screen.getByRole("button", { name: "Save draft" })).toHaveProperty(
      "disabled",
      false,
    ),
  );
  fireEvent.click(screen.getByRole("button", { name: "Save draft" }));
  await waitFor(() => expect(variantBodies()).toHaveLength(1));
  expect(
    request.mock.calls.some(([path]) => path.endsWith("/preferences")),
  ).toBe(false);
  expect(variantBodies()[0]).not.toHaveProperty("language");
  expect(variantBodies()[0]).not.toHaveProperty("languagePreference");
  expect(variantBodies()[0].input.options).not.toHaveProperty("language");
});

it.each([0, -1, 1.5, 2147483648, "3", null])(
  "rejects malformed preference version %s",
  async (version) => {
    languageTransport();
    const original = request.getMockImplementation();
    if (!original) throw Error("Missing transport");
    request.mockImplementation((path, init) =>
      path.endsWith("/preferences")
        ? Promise.resolve({ workspace: { language: "French", version } })
        : original(path, init),
    );
    render(
      <StudioBuilder slug="slideshow" notify={vi.fn()} onSaved={vi.fn()} />,
    );
    await screen.findByText("Workspace writing language is unavailable.");
    expect(screen.getByRole("button", { name: "Save draft" })).toHaveProperty(
      "disabled",
      true,
    );
    expect(
      screen.getByRole("button", { name: "Reload writing language" }),
    ).toBeTruthy();
    expect(request.mock.calls.some(([, init]) => init?.method === "POST")).toBe(
      false,
    );
  },
);
it("discards a late preference failure from the previous session", async () => {
  languageTransport();
  const original = request.getMockImplementation();
  if (!original) throw Error("Missing transport");
  let reject!: (failure: Error) => void;
  let first = true;
  request.mockImplementation((path, init) => {
    if (path.endsWith("/preferences") && first) {
      first = false;
      return new Promise((_, fail) => {
        reject = fail;
      });
    }
    return original(path, init);
  });
  const view = render(
    <StudioBuilder slug="slideshow" notify={vi.fn()} onSaved={vi.fn()} />,
  );
  scopeState.sessionId = "next-session";
  view.rerender(
    <StudioBuilder slug="slideshow" notify={vi.fn()} onSaved={vi.fn()} />,
  );
  await screen.findByText("Workspace default Spanish");
  await act(async () => reject(Error("Old session failed")));
  expect(screen.queryByText("Old session failed")).toBeNull();
});
it("discards a late draft save completion after a session change", async () => {
  languageTransport();
  const original = request.getMockImplementation();
  if (!original) throw Error("Missing transport");
  let finish!: (value: unknown) => void;
  request.mockImplementation((path, init) =>
    path.endsWith("/variants")
      ? new Promise((resolve) => {
          finish = resolve;
        })
      : original(path, init),
  );
  const notify = vi.fn();
  const onSaved = vi.fn();
  const view = render(
    <StudioBuilder slug="slideshow" notify={notify} onSaved={onSaved} />,
  );
  await screen.findByText("Workspace default Spanish");
  fireEvent.click(screen.getByRole("button", { name: "Save draft" }));
  await waitFor(() => expect(finish).toBeTypeOf("function"));
  scopeState.sessionId = "next-session";
  view.rerender(
    <StudioBuilder slug="slideshow" notify={notify} onSaved={onSaved} />,
  );
  await screen.findByText("Workspace default Spanish");
  await act(async () => finish({ variant: { id: "old-variant" } }));
  expect(notify).not.toHaveBeenCalled();
  expect(onSaved).not.toHaveBeenCalled();
  expect(
    screen.queryByRole("button", { name: "Save a new draft revision" }),
  ).toBeNull();
});
it("invalidates a saved draft and pending quote when the user changes language", async () => {
  languageTransport();
  const original = request.getMockImplementation();
  if (!original) throw Error("Missing transport");
  let finish!: (value: unknown) => void;
  request.mockImplementation((path, init) =>
    path.endsWith("/capabilities")
      ? Promise.resolve({
          capabilities: [
            {
              formatKey: "slideshow",
              modeKey: "slideshow",
              available: true,
              models: [{ key: "checked-model", operation: "video" }],
              options: ["language"],
            },
          ],
        })
      : path.endsWith("/quotes")
        ? new Promise((resolve) => {
            finish = resolve;
          })
        : original(path, init),
  );
  render(<StudioBuilder slug="slideshow" notify={vi.fn()} onSaved={vi.fn()} />);
  fireEvent.click(
    await screen.findByRole("checkbox", { name: /Reference set/ }),
  );
  fireEvent.change(screen.getByLabelText("Script or prompt"), {
    target: { value: "Script" },
  });
  fireEvent.click(screen.getByRole("button", { name: "Save draft" }));
  await screen.findByRole("button", { name: "Save a new draft revision" });
  fireEvent.click(screen.getByRole("button", { name: "Get current quote" }));
  await waitFor(() => expect(finish).toBeTypeOf("function"));
  fireEvent.change(screen.getByLabelText("Language"), {
    target: { value: "fr" },
  });
  await act(async () => finish({ quoteId: "old-quote", price: {} }));
  expect(screen.queryByText("Server quote")).toBeNull();
  expect(
    screen.getByRole("button", { name: "Get current quote" }),
  ).toHaveProperty("disabled", true);
  expect(screen.getByRole("button", { name: "Save draft" })).toBeTruthy();
});
it("sends no option language when the provider does not support it", async () => {
  languageTransport("French", 2147483647);
  const original = request.getMockImplementation();
  if (!original) throw Error("Missing transport");
  request.mockImplementation((path, init) =>
    path.endsWith("/capabilities")
      ? Promise.resolve({ capabilities: [] })
      : original(path, init),
  );
  render(<StudioBuilder slug="slideshow" notify={vi.fn()} onSaved={vi.fn()} />);
  await screen.findByText("Workspace default French");
  fireEvent.click(screen.getByRole("button", { name: "Save draft" }));
  await waitFor(() => expect(variantBodies()).toHaveLength(1));
  expect(variantBodies()[0]).toMatchObject({
    languagePreference: { language: "fr", version: 2147483647 },
  });
  expect(variantBodies()[0].input.options).not.toHaveProperty("language");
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
