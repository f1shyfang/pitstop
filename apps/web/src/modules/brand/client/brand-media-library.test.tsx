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
import { uploadCreativeMedia } from "../../creative/client/media-upload";
import type { CreativeMediaRecord } from "../../creative/client/workspace-client";
import type { BrandMediaView } from "../domain/media";
import { BrandMediaLibrary } from "./brand-media-library";

const harness = vi.hoisted(() => ({
  workspace: {
    status: "ready" as "ready" | "loading" | "unavailable",
    id: "workspace-a" as string | undefined,
    actorId: "actor-a" as string | undefined,
    generation: 1,
  },
  request: vi.fn(),
  upload: vi.fn(),
}));

vi.mock("../../creative/client/workspace-client", () => ({
  useWorkspace: () => harness.workspace,
  useWorkspaceApi: () => ({
    request: harness.request,
    signal: new AbortController().signal,
    isCurrent: () => true,
  }),
  workspaceScopeKey: (workspace: typeof harness.workspace) =>
    `${workspace.actorId}:${workspace.id}:${workspace.generation}`,
  uploadCreativeMedia: (...args: unknown[]) => harness.upload(...args),
}));

vi.mock("next/image", () => ({ default: () => null }));
vi.mock("../../../components/fastlane/ui", async () => {
  const React = await import("react");
  return {
    Button: ({
      children,
      onClick,
      disabled,
      className,
    }: {
      children: React.ReactNode;
      onClick?: () => void;
      disabled?: boolean;
      className?: string;
    }) =>
      React.createElement("button", { onClick, disabled, className }, children),
  };
});

const savedReadyImage: BrandMediaView = {
  id: "link-ready",
  workspaceId: "workspace-a",
  profileId: "profile-a",
  assetId: "asset-ready",
  usage: "general_photo",
  productId: null,
  ordinal: 0,
  createdAt: "2026-10-26T00:00:00.000Z",
  assetVersion: "1",
  availability: "ready",
  unavailableReason: null,
  previewUrl: "https://private.test/image",
  mimeType: "image/jpeg",
  measuredBytes: 1000,
  durationSeconds: null,
  isMain: false,
};

const savedUnavailable: BrandMediaView = {
  ...savedReadyImage,
  id: "link-unavailable",
  assetId: null,
  assetVersion: null,
  availability: "unavailable",
  unavailableReason: "missing",
  previewUrl: null,
  mimeType: null,
  measuredBytes: null,
  durationSeconds: null,
};

const savedReplacementImage: BrandMediaView = {
  ...savedReadyImage,
  id: "link-new",
  assetId: "asset-new",
  assetVersion: "3",
};

const savedPronunciation: BrandMediaView = {
  ...savedReadyImage,
  id: "link-pronunciation",
  assetId: "asset-pronunciation",
  assetVersion: "audio-v1",
  usage: "pronunciation",
  mimeType: "audio/wav",
};

const savedDemo: BrandMediaView = {
  ...savedReadyImage,
  id: "link-demo",
  assetId: "asset-demo",
  assetVersion: "demo-v1",
  usage: "demo",
  mimeType: "video/mp4",
  durationSeconds: 29,
};

function readyCreativeImage(): CreativeMediaRecord {
  return {
    id: "asset-new",
    context: "library",
    mimeType: "image/jpeg",
    bytes: 1000,
    mediaType: "image",
    status: "ready",
    version: 3,
    width: 100,
    height: 100,
  };
}

function readyCreativeVideo(): CreativeMediaRecord {
  return {
    id: "asset-demo",
    context: "demo_video",
    mimeType: "video/mp4",
    bytes: 1000,
    mediaType: "video",
    status: "ready",
    version: 4,
    durationMs: 29_000,
  };
}

function setupRequest(initialItems: BrandMediaView[] = []) {
  harness.request.mockImplementation(
    async (path: string, init?: RequestInit) => {
      if (path.endsWith("/profile")) return { revision: 7 };
      if (path.includes("/media?") && (!init || init.method === "GET"))
        return { items: initialItems, nextCursor: null };
      if (path.endsWith("/media") && init?.method === "POST")
        return { revision: 8, result: [], replayed: false };
      if (path.includes("/media/") && init?.method === "DELETE")
        return { revision: 8, result: null, replayed: false };
      if (path.includes("/media/") && init?.method === "PATCH")
        return { revision: 8, result: null, replayed: false };
      throw new Error(`Unexpected request ${init?.method ?? "GET"} ${path}`);
    },
  );
}

function renderLibrary(kind: "photos" | "demo" = "photos", notify = vi.fn()) {
  return render(<BrandMediaLibrary kind={kind} notify={notify} />);
}

function fileInput() {
  return screen.getByLabelText(
    /Choose (?:photos or videos|demo videos)/u,
  ) as HTMLInputElement;
}

async function waitForLibraryLoad() {
  await waitFor(() =>
    expect(
      harness.request.mock.calls.some(([path]) => path.includes("/media?")),
    ).toBe(true),
  );
  await waitFor(() =>
    expect(screen.queryByText("Loading saved Brand media…")).toBeNull(),
  );
}

beforeEach(() => {
  harness.workspace = {
    status: "ready",
    id: "workspace-a",
    actorId: "actor-a",
    generation: 1,
  };
  harness.request.mockReset();
  harness.upload.mockReset();
  setupRequest();
});

afterEach(() => {
  cleanup();
  vi.restoreAllMocks();
});

describe("Brand media library", () => {
  it("validates mixed profile media and only shows usages supported by the current library", async () => {
    setupRequest([savedReadyImage, savedDemo, savedPronunciation]);
    renderLibrary("photos");

    await waitForLibraryLoad();

    expect(screen.getAllByText("General photo").length).toBeGreaterThan(0);
    expect(screen.queryByText("Demo video")).toBeNull();
    expect(screen.queryByRole("alert")).toBeNull();
    expect(
      harness.request.mock.calls.some(([path]) =>
        path.includes("productId=null"),
      ),
    ).toBe(true);
  });

  it("continues pagination when a page contains only pronunciation media", async () => {
    const mediaRequests: string[] = [];
    harness.request.mockImplementation(
      async (path: string, init?: RequestInit) => {
        if (path.endsWith("/profile")) return { revision: 7 };
        if (path.includes("/media?") && (!init || init.method === "GET")) {
          mediaRequests.push(path);
          return mediaRequests.length === 1
            ? { items: [savedPronunciation], nextCursor: "next-page" }
            : { items: [savedReadyImage], nextCursor: null };
        }
        throw new Error(`Unexpected request ${init?.method ?? "GET"} ${path}`);
      },
    );
    renderLibrary("photos");

    await waitForLibraryLoad();

    expect(mediaRequests).toHaveLength(2);
    expect(mediaRequests[1]).toContain("cursor=next-page");
    expect(screen.getAllByText("General photo").length).toBeGreaterThan(0);
    expect(screen.queryByRole("alert")).toBeNull();
  });

  it.each([
    ["malformed pronunciation", { ...savedPronunciation, previewUrl: 17 }],
    ["unknown usage", { ...savedPronunciation, usage: "foreign_context" }],
    ["product image usage", { ...savedReadyImage, usage: "product_image" }],
    ["product-scoped media", { ...savedReadyImage, productId: "product-a" }],
  ] as const)(
    "rejects %s in the non-product library response",
    async (_label, item) => {
      setupRequest([item as unknown as BrandMediaView]);
      renderLibrary();

      const alert = await screen.findByRole("alert");
      expect(alert.textContent).toContain(
        "Brand returned media outside this workspace library.",
      );
    },
  );

  it("uploads through Creative and attaches the exact ready version to Brand", async () => {
    harness.upload.mockResolvedValue(readyCreativeImage());
    renderLibrary();
    await waitForLibraryLoad();

    fireEvent.change(fileInput(), {
      target: {
        files: [new File(["photo"], "product.jpg", { type: "image/jpeg" })],
      },
    });
    fireEvent.click(
      screen.getByRole("button", { name: "Upload and verify selected files" }),
    );
    await screen.findByText("Ready in Creative · not attached");
    fireEvent.click(
      screen.getByRole("button", { name: "Save 1 Brand association" }),
    );

    await waitFor(() => {
      const post = harness.request.mock.calls.find(
        ([path, init]) => path.endsWith("/media") && init?.method === "POST",
      );
      expect(post).toBeDefined();
      const body = JSON.parse(post?.[1]?.body as string) as {
        usage: string;
        expectedRevision: number;
        assets: { assetId: string; expectedAssetVersion: string }[];
      };
      expect(body).toEqual({
        expectedRevision: 7,
        usage: "general_photo",
        assets: [{ assetId: "asset-new", expectedAssetVersion: "3" }],
      });
    });
    expect(harness.upload).toHaveBeenCalledWith(
      expect.anything(),
      expect.any(File),
      "library",
      expect.any(Function),
      expect.any(Object),
    );
  });

  it("recovers a ready but unattached Creative asset after Brand reload", async () => {
    const verifiedAsset = readyCreativeImage();
    const recoveredLink: BrandMediaView = {
      ...savedReadyImage,
      id: "link-recovered",
      assetId: verifiedAsset.id,
      assetVersion: String(verifiedAsset.version),
    };
    let savedLinks: BrandMediaView[] = [];
    let revision = 7;
    harness.upload.mockResolvedValue(verifiedAsset);
    harness.request.mockImplementation(
      async (path: string, init?: RequestInit) => {
        if (path.endsWith("/profile")) return { revision };
        if (
          path.includes("/creative/media?") &&
          (!init || init.method === "GET")
        )
          return { media: [verifiedAsset], nextCursor: null };
        if (path.includes("/media?") && (!init || init.method === "GET"))
          return { items: savedLinks, nextCursor: null };
        if (path.endsWith("/media") && init?.method === "POST") {
          savedLinks = [recoveredLink];
          revision = 8;
          return { revision: 8, result: [recoveredLink], replayed: false };
        }
        throw new Error(`Unexpected request ${init?.method ?? "GET"} ${path}`);
      },
    );

    const firstMount = renderLibrary();
    await waitForLibraryLoad();
    fireEvent.change(fileInput(), {
      target: {
        files: [
          new File(["photo"], "recover-after-reload.jpg", {
            type: "image/jpeg",
          }),
        ],
      },
    });
    fireEvent.click(
      screen.getByRole("button", { name: "Upload and verify selected files" }),
    );
    await screen.findByText("Ready in Creative · not attached");
    expect(harness.upload).toHaveBeenCalledTimes(1);
    firstMount.unmount();

    renderLibrary();
    await waitForLibraryLoad();

    fireEvent.click(
      screen.getByRole("button", { name: "Browse existing Creative media" }),
    );
    await screen.findByText("asset-new");
    expect(
      harness.request.mock.calls.some(
        ([path, init]) =>
          path.includes("/creative/media?") &&
          (!init || init.method === "GET") &&
          path.includes("context=library"),
      ),
    ).toBe(true);
    fireEvent.click(
      screen.getByRole("button", { name: "Select asset-new version 3" }),
    );
    fireEvent.click(
      screen.getByRole("button", { name: "Save 1 Brand association" }),
    );

    await waitFor(() => {
      const post = harness.request.mock.calls.find(
        ([path, init]) => path.endsWith("/media") && init?.method === "POST",
      );
      expect(post).toBeDefined();
      expect(JSON.parse(post?.[1]?.body as string)).toEqual({
        expectedRevision: 7,
        usage: "general_photo",
        assets: [{ assetId: "asset-new", expectedAssetVersion: "3" }],
      });
    });
    await screen.findByRole("link", { name: "Open private preview" });
    expect(harness.upload).toHaveBeenCalledTimes(1);
  });

  it("filters untrusted and incompatible Creative list rows before selection", async () => {
    const eligibleShape = readyCreativeImage();
    const invalidRows = [
      { ...eligibleShape, id: "wrong-context", context: "demo_video" },
      {
        ...eligibleShape,
        id: "unsupported-mime",
        mimeType: "image/gif",
      },
      { ...eligibleShape, id: "oversized-dimensions", width: 5000 },
      { ...eligibleShape, id: "zero-version", version: 0 },
      {
        ...readyCreativeVideo(),
        id: "invalid-duration",
        context: "library",
        durationMs: Number.NaN,
      },
      { ...eligibleShape, id: "not-ready", status: "rejected" },
    ];
    harness.request.mockImplementation(
      async (path: string, init?: RequestInit) => {
        if (path.endsWith("/profile")) return { revision: 7 };
        if (
          path.includes("/creative/media?") &&
          (!init || init.method === "GET")
        )
          return { media: invalidRows, nextCursor: null };
        if (path.includes("/media?") && (!init || init.method === "GET"))
          return { items: [], nextCursor: null };
        throw new Error(`Unexpected request ${init?.method ?? "GET"} ${path}`);
      },
    );
    renderLibrary();
    await waitForLibraryLoad();
    fireEvent.click(
      screen.getByRole("button", { name: "Browse existing Creative media" }),
    );

    expect(
      await screen.findByText(
        "No ready Creative media can be attached to this Brand library.",
      ),
    ).toBeTruthy();
    for (const row of invalidRows)
      expect(screen.queryByText(row.id)).toBeNull();
    expect(harness.upload).not.toHaveBeenCalled();
  });

  it("continues past an all-ineligible Creative page to recover a later ready row", async () => {
    const laterAsset = { ...readyCreativeImage(), id: "asset-later-page" };
    harness.request.mockImplementation(
      async (path: string, init?: RequestInit) => {
        if (path.endsWith("/profile")) return { revision: 7 };
        if (
          path.includes("/creative/media?") &&
          (!init || init.method === "GET")
        ) {
          const query = new URL(path, "https://app.test").searchParams;
          return query.get("cursor") === "page-2"
            ? { media: [laterAsset], nextCursor: null }
            : {
                media: [
                  {
                    ...readyCreativeImage(),
                    id: "not-ready-first-page",
                    status: "rejected",
                  },
                ],
                nextCursor: "page-2",
              };
        }
        if (path.includes("/media?") && (!init || init.method === "GET"))
          return { items: [], nextCursor: null };
        if (path.endsWith("/media") && init?.method === "POST")
          return { revision: 8, result: [], replayed: false };
        throw new Error(`Unexpected request ${init?.method ?? "GET"} ${path}`);
      },
    );
    renderLibrary();
    await waitForLibraryLoad();
    fireEvent.click(
      screen.getByRole("button", { name: "Browse existing Creative media" }),
    );
    expect(
      await screen.findByText(/No eligible items on this page/u),
    ).toBeTruthy();
    fireEvent.click(
      screen.getByRole("button", { name: "Load more existing media" }),
    );
    fireEvent.click(
      await screen.findByRole("button", {
        name: "Select asset-later-page version 3",
      }),
    );
    fireEvent.click(
      screen.getByRole("button", { name: "Save 1 Brand association" }),
    );

    await waitFor(() => {
      const post = harness.request.mock.calls.find(
        ([path, init]) => path.endsWith("/media") && init?.method === "POST",
      );
      expect(JSON.parse(post?.[1]?.body as string)).toEqual({
        expectedRevision: 7,
        usage: "general_photo",
        assets: [{ assetId: "asset-later-page", expectedAssetVersion: "3" }],
      });
    });
    const creativeListCalls = harness.request.mock.calls.filter(([path]) =>
      path.includes("/creative/media?"),
    );
    expect(creativeListCalls).toHaveLength(2);
    expect(creativeListCalls[1]?.[0]).toContain("cursor=page-2");
    expect(harness.upload).not.toHaveBeenCalled();
  });

  it("shows and retries an existing-media list failure", async () => {
    let creativeReads = 0;
    const retryAsset = { ...readyCreativeImage(), id: "asset-after-retry" };
    harness.request.mockImplementation(
      async (path: string, init?: RequestInit) => {
        if (path.endsWith("/profile")) return { revision: 7 };
        if (
          path.includes("/creative/media?") &&
          (!init || init.method === "GET")
        ) {
          creativeReads += 1;
          if (creativeReads === 1) throw new Error("Creative list timed out");
          return { media: [retryAsset], nextCursor: null };
        }
        if (path.includes("/media?") && (!init || init.method === "GET"))
          return { items: [], nextCursor: null };
        throw new Error(`Unexpected request ${init?.method ?? "GET"} ${path}`);
      },
    );
    renderLibrary();
    await waitForLibraryLoad();
    fireEvent.click(
      screen.getByRole("button", { name: "Browse existing Creative media" }),
    );
    expect(await screen.findByText("Creative list timed out")).toBeTruthy();
    fireEvent.click(
      screen.getByRole("button", { name: "Retry existing media list" }),
    );
    expect(await screen.findByText("asset-after-retry")).toBeTruthy();
    expect(creativeReads).toBe(2);
    expect(harness.upload).not.toHaveBeenCalled();
  });

  it("ignores a late existing-media response after workspace generation changes", async () => {
    let resolveWorkspaceA: ((value: unknown) => void) | undefined;
    let creativeReads = 0;
    const staleAsset = { ...readyCreativeImage(), id: "workspace-a-asset" };
    const currentAsset = { ...readyCreativeImage(), id: "workspace-b-asset" };
    harness.request.mockImplementation(
      async (path: string, init?: RequestInit) => {
        if (path.endsWith("/profile")) return { revision: 7 };
        if (
          path.includes("/creative/media?") &&
          (!init || init.method === "GET")
        ) {
          creativeReads += 1;
          if (creativeReads === 1)
            return new Promise((resolve) => {
              resolveWorkspaceA = resolve;
            });
          return { media: [currentAsset], nextCursor: null };
        }
        if (path.includes("/media?") && (!init || init.method === "GET"))
          return { items: [], nextCursor: null };
        throw new Error(`Unexpected request ${init?.method ?? "GET"} ${path}`);
      },
    );
    const view = renderLibrary();
    await waitForLibraryLoad();
    fireEvent.click(
      screen.getByRole("button", { name: "Browse existing Creative media" }),
    );
    await waitFor(() => expect(resolveWorkspaceA).toBeDefined());

    harness.workspace = {
      status: "ready",
      id: "workspace-b",
      actorId: "actor-b",
      generation: 2,
    };
    view.rerender(<BrandMediaLibrary kind="photos" notify={vi.fn()} />);
    await waitFor(() =>
      expect(
        harness.request.mock.calls.filter(([path]) =>
          path.endsWith("/profile"),
        ),
      ).toHaveLength(2),
    );
    await waitFor(() =>
      expect(screen.queryByText("Loading saved Brand media…")).toBeNull(),
    );
    fireEvent.click(
      screen.getByRole("button", { name: "Browse existing Creative media" }),
    );
    expect(await screen.findByText("workspace-b-asset")).toBeTruthy();

    await act(async () => {
      resolveWorkspaceA?.({ media: [staleAsset], nextCursor: null });
    });
    expect(screen.queryByText("workspace-a-asset")).toBeNull();
    expect(screen.getByText("workspace-b-asset")).toBeTruthy();
    expect(harness.upload).not.toHaveBeenCalled();
  });

  it("uses only demo-context media in the Brand demo picker", async () => {
    const demo = readyCreativeVideo();
    const mismatchedLibraryClip = {
      ...demo,
      id: "wrong-demo-context",
      context: "library",
    };
    harness.request.mockImplementation(
      async (path: string, init?: RequestInit) => {
        if (path.endsWith("/profile")) return { revision: 7 };
        if (
          path.includes("/creative/media?") &&
          (!init || init.method === "GET")
        )
          return { media: [demo, mismatchedLibraryClip], nextCursor: null };
        if (path.includes("/media?") && (!init || init.method === "GET"))
          return { items: [], nextCursor: null };
        if (path.endsWith("/media") && init?.method === "POST")
          return { revision: 8, result: [], replayed: false };
        throw new Error(`Unexpected request ${init?.method ?? "GET"} ${path}`);
      },
    );
    renderLibrary("demo");
    await waitForLibraryLoad();
    fireEvent.click(
      screen.getByRole("button", { name: "Browse existing Creative media" }),
    );
    fireEvent.click(
      await screen.findByRole("button", {
        name: "Select asset-demo version 4",
      }),
    );
    fireEvent.click(
      screen.getByRole("button", { name: "Save 1 Brand association" }),
    );

    await waitFor(() => {
      const post = harness.request.mock.calls.find(
        ([path, init]) => path.endsWith("/media") && init?.method === "POST",
      );
      expect(JSON.parse(post?.[1]?.body as string)).toEqual({
        expectedRevision: 7,
        usage: "demo",
        assets: [{ assetId: "asset-demo", expectedAssetVersion: "4" }],
      });
    });
    const listing = harness.request.mock.calls.find(([path]) =>
      path.includes("/creative/media?"),
    );
    expect(listing?.[0]).toContain("context=demo_video");
    expect(screen.queryByText("wrong-demo-context")).toBeNull();
    expect(harness.upload).not.toHaveBeenCalled();
  });

  it("keeps a recovered selection across conflict and refreshes its exact version without reupload", async () => {
    const assetV3 = { ...readyCreativeImage(), id: "asset-version-refresh" };
    const assetV4 = { ...assetV3, version: 4 };
    const recoveredLink: BrandMediaView = {
      ...savedReadyImage,
      id: "link-version-refresh",
      assetId: assetV3.id,
      assetVersion: "4",
    };
    let savedLinks: BrandMediaView[] = [];
    let listVersion = 3;
    let revision = 7;
    let postAttempts = 0;
    harness.request.mockImplementation(
      async (path: string, init?: RequestInit) => {
        if (path.endsWith("/profile")) return { revision };
        if (
          path.includes("/creative/media?") &&
          (!init || init.method === "GET")
        )
          return {
            media: [listVersion === 3 ? assetV3 : assetV4],
            nextCursor: null,
          };
        if (path.includes("/media?") && (!init || init.method === "GET"))
          return { items: savedLinks, nextCursor: null };
        if (path.endsWith("/media") && init?.method === "POST") {
          postAttempts += 1;
          const body = JSON.parse(init.body as string) as {
            assets: { assetId: string; expectedAssetVersion: string }[];
          };
          if (postAttempts === 1) {
            expect(body.assets[0]?.expectedAssetVersion).toBe("3");
            throw {
              code: "CONFLICT",
              status: 409,
              message: "Asset version changed",
            };
          }
          expect(body.assets[0]?.expectedAssetVersion).toBe("4");
          savedLinks = [recoveredLink];
          revision = 8;
          return { revision, result: [recoveredLink], replayed: false };
        }
        throw new Error(`Unexpected request ${init?.method ?? "GET"} ${path}`);
      },
    );
    renderLibrary();
    await waitForLibraryLoad();
    fireEvent.click(
      screen.getByRole("button", { name: "Browse existing Creative media" }),
    );
    fireEvent.click(
      await screen.findByRole("button", {
        name: "Select asset-version-refresh version 3",
      }),
    );
    fireEvent.click(
      screen.getByRole("button", { name: "Save 1 Brand association" }),
    );
    await waitFor(() => expect(postAttempts).toBe(1));
    await screen.findByRole("button", { name: "Reload current library" });

    listVersion = 4;
    fireEvent.click(
      screen.getByRole("button", { name: "Refresh ready media" }),
    );
    fireEvent.click(
      await screen.findByRole("button", {
        name: "Refresh selected asset to version 4",
      }),
    );
    await screen.findByText(
      "Updated the selected Creative reference to its current version.",
    );
    fireEvent.click(
      screen.getByRole("button", { name: "Save 1 Brand association" }),
    );

    await screen.findByRole("link", { name: "Open private preview" });
    expect(postAttempts).toBe(2);
    expect(harness.upload).not.toHaveBeenCalled();
  });

  it.each(["saved", "removed", "unreadable"])(
    "reuses the exact attach command after a newer revision and verifies the current result: %s",
    async (mode) => {
      harness.upload.mockResolvedValue(readyCreativeImage());
      let profileRevision = 7;
      let postCount = 0;
      let outage = mode === "unreadable";
      harness.request.mockImplementation(
        async (path: string, init?: RequestInit) => {
          if (path.endsWith("/profile")) return { revision: profileRevision };
          if (path.includes("/media?") && (!init || init.method === "GET")) {
            if (postCount === 2 && outage)
              throw Error("Unable to verify the current library.");
            return {
              items:
                postCount === 2 && mode === "saved"
                  ? [savedReplacementImage]
                  : [],
              nextCursor: null,
            };
          }
          if (path.endsWith("/media") && init?.method === "POST") {
            postCount += 1;
            if (postCount === 1)
              throw new Error("Response connection was lost");
            return {
              revision: 8,
              result: [savedReplacementImage],
              replayed: true,
            };
          }
          throw new Error(
            `Unexpected request ${init?.method ?? "GET"} ${path}`,
          );
        },
      );
      renderLibrary();
      await waitForLibraryLoad();
      fireEvent.change(fileInput(), {
        target: {
          files: [
            new File(["photo"], "retry-command.jpg", { type: "image/jpeg" }),
          ],
        },
      });
      fireEvent.click(
        screen.getByRole("button", {
          name: "Upload and verify selected files",
        }),
      );
      await screen.findByText("Ready in Creative · not attached");
      fireEvent.click(
        screen.getByRole("button", { name: "Save 1 Brand association" }),
      );
      await screen.findByText("Response connection was lost");
      const firstPost = harness.request.mock.calls.find(
        ([path, init]) => path.endsWith("/media") && init?.method === "POST",
      );
      expect(firstPost).toBeDefined();

      profileRevision = 8;
      fireEvent.click(screen.getByRole("button", { name: "Refresh library" }));
      await waitFor(() =>
        expect(screen.queryByText("Loading saved Brand media…")).toBeNull(),
      );
      expect(screen.getByText("Ready in Creative · not attached")).toBeTruthy();
      fireEvent.click(
        screen.getByRole("button", { name: "Save 1 Brand association" }),
      );
      if (mode === "saved")
        await screen.findByText("Ready media associations saved to Brand.");
      else {
        await screen.findByText(
          mode === "removed"
            ? /no longer includes every reviewed file/
            : /Unable to verify the current library/,
        );
        expect(
          screen.queryByText("Ready media associations saved to Brand."),
        ).toBeNull();
        expect(screen.getByText("retry-command.jpg")).toBeTruthy();
        expect(
          screen.getByRole("button", { name: "Save 1 Brand association" }),
        ).toHaveProperty("disabled", mode === "unreadable");
        if (outage) {
          expect(
            screen.getByText(
              /Refresh the library to check which files are still saved/,
            ),
          ).toBeTruthy();
          outage = false;
          profileRevision = 10;
          fireEvent.click(
            screen.getByRole("button", { name: "Refresh library" }),
          );
          await screen.findByText("Ready in Creative · not attached");
          expect(
            screen.queryByText(
              /Refresh the library to check which files are still saved/,
            ),
          ).toBeNull();
          expect(
            screen.getByRole("button", { name: "Save 1 Brand association" }),
          ).toHaveProperty("disabled", false);
        }
      }

      const posts = harness.request.mock.calls.filter(
        ([path, init]) => path.endsWith("/media") && init?.method === "POST",
      );
      expect(posts).toHaveLength(2);
      expect(posts[1]?.[1]?.body).toBe(posts[0]?.[1]?.body);
      expect(new Headers(posts[1]?.[1]?.headers).get("Idempotency-Key")).toBe(
        new Headers(posts[0]?.[1]?.headers).get("Idempotency-Key"),
      );
      expect(JSON.parse(posts[1]?.[1]?.body as string)).toHaveProperty(
        "expectedRevision",
        7,
      );
    },
  );

  it("uses Creative's demo-video context and attaches a versioned demo association", async () => {
    harness.upload.mockResolvedValue(readyCreativeVideo());
    renderLibrary("demo");
    await waitForLibraryLoad();
    fireEvent.change(fileInput(), {
      target: {
        files: [new File(["clip"], "demo.mp4", { type: "video/mp4" })],
      },
    });
    fireEvent.click(
      screen.getByRole("button", { name: "Upload and verify selected files" }),
    );
    await screen.findByText("Ready in Creative · not attached");
    fireEvent.click(
      screen.getByRole("button", { name: "Save 1 Brand association" }),
    );

    await waitFor(() => {
      expect(harness.upload).toHaveBeenCalledWith(
        expect.anything(),
        expect.any(File),
        "demo_video",
        expect.any(Function),
        expect.any(Object),
      );
      const post = harness.request.mock.calls.find(
        ([path, init]) => path.endsWith("/media") && init?.method === "POST",
      );
      const body = JSON.parse(post?.[1]?.body as string) as {
        usage: string;
        expectedRevision: number;
        assets: { assetId: string; expectedAssetVersion: string }[];
      };
      expect(body).toEqual({
        expectedRevision: 7,
        usage: "demo",
        assets: [{ assetId: "asset-demo", expectedAssetVersion: "4" }],
      });
    });
  });

  it("manually assigns a supported past-ad image and sends its versioned ready reference", async () => {
    harness.upload.mockResolvedValue(readyCreativeImage());
    renderLibrary();
    await waitForLibraryLoad();
    fireEvent.change(fileInput(), {
      target: {
        files: [new File(["ad"], "past-ad.jpg", { type: "image/jpeg" })],
      },
    });
    fireEvent.change(screen.getByLabelText("Media purpose"), {
      target: { value: "past_ad" },
    });
    expect(screen.getByRole("option", { name: "Past ad image" })).toBeTruthy();
    fireEvent.click(
      screen.getByRole("button", { name: "Upload and verify selected files" }),
    );
    await screen.findByText("Ready in Creative · not attached");
    fireEvent.click(
      screen.getByRole("button", { name: "Save 1 Brand association" }),
    );

    await waitFor(() => {
      expect(harness.upload).toHaveBeenCalledWith(
        expect.anything(),
        expect.any(File),
        "library",
        expect.any(Function),
        expect.any(Object),
      );
      const post = harness.request.mock.calls.find(
        ([path, init]) => path.endsWith("/media") && init?.method === "POST",
      );
      const body = JSON.parse(post?.[1]?.body as string) as {
        usage: string;
        expectedRevision: number;
        assets: { assetId: string; expectedAssetVersion: string }[];
      };
      expect(body).toEqual({
        expectedRevision: 7,
        usage: "past_ad",
        assets: [{ assetId: "asset-new", expectedAssetVersion: "3" }],
      });
    });
  });

  it("preflights past-ad images at the 10 MiB bound before Creative upload", async () => {
    renderLibrary();
    await waitForLibraryLoad();
    const tooLarge = new File(
      [new Uint8Array(10 * 1024 * 1024 + 1)],
      "large-past-ad.png",
      { type: "image/png" },
    );
    fireEvent.change(fileInput(), { target: { files: [tooLarge] } });
    fireEvent.change(screen.getByLabelText("Media purpose"), {
      target: { value: "past_ad" },
    });

    expect(
      await screen.findByText("Images must be 10 MiB or smaller."),
    ).toBeTruthy();
    expect(harness.upload).not.toHaveBeenCalled();
  });

  it("retains a failed file and retries it without asking the user to reselect it", async () => {
    harness.upload.mockImplementation(uploadCreativeMedia);
    const libraryRequest = harness.request.getMockImplementation();
    if (!libraryRequest) throw new Error("Brand request fixture is missing.");
    let uploadAttempts = 0;
    harness.request.mockImplementation(
      async (path: string, init?: RequestInit) => {
        if (path.endsWith("/creative/media/uploads")) {
          uploadAttempts += 1;
          if (uploadAttempts === 1)
            throw new Error("Temporary Creative timeout");
          return { status: "ready", media: readyCreativeImage() };
        }
        return libraryRequest(path, init);
      },
    );
    renderLibrary();
    await waitForLibraryLoad();
    fireEvent.change(fileInput(), {
      target: {
        files: [new File(["photo"], "retry.jpg", { type: "image/jpeg" })],
      },
    });

    fireEvent.click(
      screen.getByRole("button", { name: "Upload and verify selected files" }),
    );
    await screen.findByText("Temporary Creative timeout");
    expect(screen.getByText("retry.jpg")).toBeTruthy();

    fireEvent.click(
      screen.getByRole("button", { name: "Upload and verify selected files" }),
    );
    await screen.findByText("Ready in Creative · not attached");
    expect(harness.upload).toHaveBeenCalledTimes(2);
    const uploadRequests = harness.request.mock.calls.filter(([path]) =>
      path.endsWith("/creative/media/uploads"),
    );
    const firstKey = new Headers(uploadRequests[0][1].headers).get(
      "Idempotency-Key",
    );
    expect(firstKey).toMatch(/^[0-9a-f-]{36}$/i);
    expect(
      new Headers(uploadRequests[1][1].headers).get("Idempotency-Key"),
    ).toBe(firstKey);
    expect(screen.getByText("retry.jpg")).toBeTruthy();
  });

  it("enforces a 20-file total across repeated selections", async () => {
    renderLibrary();
    await waitForLibraryLoad();
    fireEvent.change(fileInput(), {
      target: {
        files: Array.from(
          { length: 20 },
          (_, index) =>
            new File(["x"], `photo-${index}.jpg`, { type: "image/jpeg" }),
        ),
      },
    });
    fireEvent.change(fileInput(), {
      target: { files: [new File(["x"], "extra.jpg", { type: "image/jpeg" })] },
    });

    expect(
      await screen.findByText(/Choose no more than 20 files/u),
    ).toBeTruthy();
    expect(
      screen
        .getAllByRole("status")
        .some(
          (node) =>
            node.textContent?.includes("20 selected") &&
            node.textContent.includes("Not yet attached to Brand."),
        ),
    ).toBe(true);
  });

  it("shows unavailable associations without metadata or preview and detaches only the Brand link", async () => {
    setupRequest([savedUnavailable]);
    renderLibrary();
    await screen.findByText("unavailable · missing in Creative");

    expect(
      screen.queryByRole("link", { name: "Open private preview" }),
    ).toBeNull();
    expect(screen.queryByText("image/jpeg")).toBeNull();
    fireEvent.click(screen.getByRole("button", { name: "Detach from Brand" }));

    await waitFor(() => {
      const deletion = harness.request.mock.calls.find(
        ([path, init]) =>
          path.endsWith("/link-unavailable") && init?.method === "DELETE",
      );
      expect(deletion).toBeDefined();
      expect(JSON.parse(deletion?.[1]?.body as string)).toEqual({
        expectedRevision: 7,
      });
    });
    expect(
      await screen.findByText(
        "Brand association removed. The file remains in Creative.",
      ),
    ).toBeTruthy();
  });

  it("keeps pending and failed saved associations visible without rendering previews", async () => {
    setupRequest([
      { ...savedReadyImage, id: "link-pending", availability: "pending" },
      { ...savedReadyImage, id: "link-failed", availability: "failed" },
    ]);
    renderLibrary();

    await screen.findByText("pending");
    await screen.findByText("failed");
    expect(screen.getAllByText("Preview unavailable")).toHaveLength(2);
    expect(
      screen.queryAllByRole("link", { name: "Open private preview" }),
    ).toHaveLength(0);
    expect(screen.queryAllByRole("img")).toHaveLength(0);
    expect(screen.queryAllByRole("video")).toHaveLength(0);
  });

  it("lets a member manually correct a saved media purpose with its current revision", async () => {
    setupRequest([savedReadyImage]);
    renderLibrary();
    await screen.findByText("Private preview");
    const purpose = screen.getByLabelText("Media purpose");
    fireEvent.change(purpose, { target: { value: "logo" } });

    await waitFor(() => {
      const patch = harness.request.mock.calls.find(
        ([path, init]) =>
          path.endsWith("/link-ready") && init?.method === "PATCH",
      );
      expect(patch).toBeDefined();
      expect(JSON.parse(patch?.[1]?.body as string)).toEqual({
        expectedRevision: 7,
        linkId: "link-ready",
        usage: "logo",
      });
    });
  });

  it("does not show late library data after switching workspace generation", async () => {
    let resolveOld: ((value: unknown) => void) | undefined;
    harness.request.mockImplementation((path: string) => {
      if (path.endsWith("/profile")) return Promise.resolve({ revision: 1 });
      if (path.includes("/media?"))
        return new Promise((resolve) => {
          resolveOld = resolve;
        });
      return Promise.reject(new Error("Unexpected request"));
    });
    const view = renderLibrary();
    await waitFor(() => expect(resolveOld).toBeDefined());

    harness.workspace = {
      status: "ready",
      id: "workspace-b",
      actorId: "actor-a",
      generation: 2,
    };
    setupRequest([]);
    view.rerender(<BrandMediaLibrary kind="photos" notify={vi.fn()} />);
    await waitForLibraryLoad();

    await act(async () => {
      resolveOld?.({ items: [savedReadyImage], nextCursor: null });
    });
    expect(screen.queryByText("General photo")).toBeNull();
    expect(
      screen.getByText(
        "No media associations saved in this Brand library yet.",
      ),
    ).toBeTruthy();
  });

  it("attaches a replacement before detaching the previous association", async () => {
    setupRequest([savedReadyImage]);
    harness.upload.mockResolvedValue(readyCreativeImage());
    harness.request.mockImplementation(
      async (path: string, init?: RequestInit) => {
        if (path.endsWith("/profile")) return { revision: 7 };
        if (path.includes("/media?") && (!init || init.method === "GET"))
          return { items: [savedReadyImage], nextCursor: null };
        if (path.endsWith("/media") && init?.method === "POST")
          return {
            revision: 8,
            result: [{ id: "link-new", assetId: "asset-new" }],
            replayed: false,
          };
        if (path.endsWith("/link-ready") && init?.method === "DELETE")
          return { revision: 9, result: null, replayed: false };
        throw new Error(`Unexpected request ${init?.method ?? "GET"} ${path}`);
      },
    );
    renderLibrary();
    await screen.findAllByText("General photo");
    fireEvent.click(
      screen.getByRole("button", { name: "Replace association" }),
    );
    fireEvent.change(fileInput(), {
      target: {
        files: [new File(["new"], "replacement.jpg", { type: "image/jpeg" })],
      },
    });
    fireEvent.click(
      screen.getByRole("button", { name: "Upload and verify selected files" }),
    );
    await screen.findByText("Ready in Creative · not attached");
    fireEvent.click(
      screen.getByRole("button", { name: "Replace selected association" }),
    );

    await waitFor(() => {
      const postIndex = harness.request.mock.calls.findIndex(
        ([path, init]) => path.endsWith("/media") && init?.method === "POST",
      );
      const deleteIndex = harness.request.mock.calls.findIndex(
        ([path, init]) =>
          path.endsWith("/link-ready") && init?.method === "DELETE",
      );
      expect(postIndex).toBeGreaterThan(-1);
      expect(deleteIndex).toBeGreaterThan(postIndex);
    });
    expect(
      screen.getByText(
        "Media association replaced. The previous file remains in Creative.",
      ),
    ).toBeTruthy();
  });

  it("keeps the attached replacement and retries only the old-link detach after a transient failure", async () => {
    setupRequest([savedReadyImage]);
    harness.upload.mockResolvedValue(readyCreativeImage());
    let deleteAttempts = 0;
    harness.request.mockImplementation(
      async (path: string, init?: RequestInit) => {
        if (path.endsWith("/profile")) return { revision: 7 };
        if (path.includes("/media?") && (!init || init.method === "GET"))
          return { items: [savedReadyImage], nextCursor: null };
        if (path.endsWith("/media") && init?.method === "POST")
          return {
            revision: 8,
            result: [{ id: "link-new", assetId: "asset-new" }],
            replayed: false,
          };
        if (path.endsWith("/link-ready") && init?.method === "DELETE") {
          deleteAttempts += 1;
          if (deleteAttempts === 1)
            throw new Error("Temporary network failure");
          return { revision: 9, result: null, replayed: false };
        }
        throw new Error(`Unexpected request ${init?.method ?? "GET"} ${path}`);
      },
    );
    renderLibrary();
    await screen.findAllByText("General photo");
    fireEvent.click(
      screen.getByRole("button", { name: "Replace association" }),
    );
    fireEvent.change(fileInput(), {
      target: {
        files: [new File(["new"], "replacement.jpg", { type: "image/jpeg" })],
      },
    });
    fireEvent.click(
      screen.getByRole("button", { name: "Upload and verify selected files" }),
    );
    await screen.findByText("Ready in Creative · not attached");
    fireEvent.click(
      screen.getByRole("button", { name: "Replace selected association" }),
    );
    await screen.findByText("Temporary network failure");
    expect(
      screen.getByText("Replacement attached · old association retained"),
    ).toBeTruthy();

    fireEvent.click(
      screen.getByRole("button", { name: "Finish replacing association" }),
    );
    await screen.findByText(
      "Media association replaced. The previous file remains in Creative.",
    );
    expect(
      harness.request.mock.calls.filter(
        ([path, init]) => path.endsWith("/media") && init?.method === "POST",
      ),
    ).toHaveLength(1);
    expect(deleteAttempts).toBe(2);
  });

  it("keeps a staged replacement through conflict reload and retries only the old-link delete", async () => {
    setupRequest([savedReadyImage]);
    harness.upload.mockResolvedValue(readyCreativeImage());
    const newLink = savedReplacementImage;
    let profileRevision = 7;
    let mediaItems = [savedReadyImage];
    let deleteAttempts = 0;
    harness.request.mockImplementation(
      async (path: string, init?: RequestInit) => {
        if (path.endsWith("/profile")) return { revision: profileRevision };
        if (path.includes("/media?") && (!init || init.method === "GET"))
          return { items: mediaItems, nextCursor: null };
        if (path.endsWith("/media") && init?.method === "POST")
          return {
            revision: 8,
            result: [{ id: "link-new", assetId: "asset-new" }],
            replayed: false,
          };
        if (path.endsWith("/link-ready") && init?.method === "DELETE") {
          deleteAttempts += 1;
          if (deleteAttempts === 1) {
            const conflict = Object.assign(
              new Error("Brand revision changed."),
              { code: "CONFLICT", status: 409 },
            );
            throw conflict;
          }
          mediaItems = [newLink];
          return { revision: 10, result: null, replayed: false };
        }
        throw new Error(`Unexpected request ${init?.method ?? "GET"} ${path}`);
      },
    );
    renderLibrary();
    await screen.findAllByText("General photo");
    fireEvent.click(
      screen.getByRole("button", { name: "Replace association" }),
    );
    fireEvent.change(fileInput(), {
      target: {
        files: [new File(["new"], "replacement.jpg", { type: "image/jpeg" })],
      },
    });
    fireEvent.click(
      screen.getByRole("button", { name: "Upload and verify selected files" }),
    );
    await screen.findByText("Ready in Creative · not attached");
    fireEvent.click(
      screen.getByRole("button", { name: "Replace selected association" }),
    );
    await screen.findByText("Brand revision changed.");
    expect(
      screen.getByText("Replacement attached · old association retained"),
    ).toBeTruthy();

    profileRevision = 9;
    mediaItems = [savedReadyImage, newLink];
    fireEvent.click(
      screen.getByRole("button", { name: "Reload current library" }),
    );
    await waitFor(() =>
      expect(screen.queryByText("Loading saved Brand media…")).toBeNull(),
    );
    expect(
      screen.getByText("Replacement attached · old association retained"),
    ).toBeTruthy();
    fireEvent.click(
      screen.getByRole("button", { name: "Finish replacing association" }),
    );
    await screen.findByText(
      "Media association replaced. The previous file remains in Creative.",
    );

    const posts = harness.request.mock.calls.filter(
      ([path, init]) => path.endsWith("/media") && init?.method === "POST",
    );
    const deletes = harness.request.mock.calls.filter(
      ([path, init]) =>
        path.endsWith("/link-ready") && init?.method === "DELETE",
    );
    expect(posts).toHaveLength(1);
    expect(deletes).toHaveLength(2);
    expect(JSON.parse(deletes[1]?.[1]?.body as string)).toHaveProperty(
      "expectedRevision",
      9,
    );
    expect(
      new Headers(deletes[1]?.[1]?.headers).get("Idempotency-Key"),
    ).not.toBe(new Headers(deletes[0]?.[1]?.headers).get("Idempotency-Key"));
  });

  it("preserves the old association and ready draft if the staged replacement disappears", async () => {
    setupRequest([savedReadyImage]);
    harness.upload.mockResolvedValue(readyCreativeImage());
    let profileRevision = 7;
    let mediaItems = [savedReadyImage];
    harness.request.mockImplementation(
      async (path: string, init?: RequestInit) => {
        if (path.endsWith("/profile")) return { revision: profileRevision };
        if (path.includes("/media?") && (!init || init.method === "GET"))
          return { items: mediaItems, nextCursor: null };
        if (path.endsWith("/media") && init?.method === "POST")
          return {
            revision: 8,
            result: [{ id: "link-new", assetId: "asset-new" }],
            replayed: false,
          };
        if (path.endsWith("/link-ready") && init?.method === "DELETE")
          throw Object.assign(new Error("Brand revision changed."), {
            code: "CONFLICT",
            status: 409,
          });
        throw new Error(`Unexpected request ${init?.method ?? "GET"} ${path}`);
      },
    );
    renderLibrary();
    await screen.findAllByText("General photo");
    fireEvent.click(
      screen.getByRole("button", { name: "Replace association" }),
    );
    fireEvent.change(fileInput(), {
      target: {
        files: [new File(["new"], "replacement.jpg", { type: "image/jpeg" })],
      },
    });
    fireEvent.click(
      screen.getByRole("button", { name: "Upload and verify selected files" }),
    );
    await screen.findByText("Ready in Creative · not attached");
    fireEvent.click(
      screen.getByRole("button", { name: "Replace selected association" }),
    );
    await screen.findByText("Brand revision changed.");

    profileRevision = 9;
    mediaItems = [savedReadyImage];
    fireEvent.click(
      screen.getByRole("button", { name: "Reload current library" }),
    );
    await screen.findByText(/The replacement association is no longer saved/u);
    expect(screen.getByText("Ready in Creative · not attached")).toBeTruthy();
    expect(screen.getByText("ready")).toBeTruthy();
    expect(
      screen.getByRole("button", { name: "Replace selected association" }),
    ).toBeTruthy();
    expect(
      harness.request.mock.calls.filter(
        ([path, init]) => path.endsWith("/media") && init?.method === "POST",
      ),
    ).toHaveLength(1);
  });

  it("recognizes an already completed detach when reload shows only the replacement", async () => {
    setupRequest([savedReadyImage]);
    harness.upload.mockResolvedValue(readyCreativeImage());
    let profileRevision = 7;
    let mediaItems = [savedReadyImage];
    harness.request.mockImplementation(
      async (path: string, init?: RequestInit) => {
        if (path.endsWith("/profile")) return { revision: profileRevision };
        if (path.includes("/media?") && (!init || init.method === "GET"))
          return { items: mediaItems, nextCursor: null };
        if (path.endsWith("/media") && init?.method === "POST")
          return {
            revision: 8,
            result: [{ id: "link-new", assetId: "asset-new" }],
            replayed: false,
          };
        if (path.endsWith("/link-ready") && init?.method === "DELETE")
          throw Object.assign(new Error("Brand revision changed."), {
            code: "CONFLICT",
            status: 409,
          });
        throw new Error(`Unexpected request ${init?.method ?? "GET"} ${path}`);
      },
    );
    renderLibrary();
    await screen.findAllByText("General photo");
    fireEvent.click(
      screen.getByRole("button", { name: "Replace association" }),
    );
    fireEvent.change(fileInput(), {
      target: {
        files: [new File(["new"], "replacement.jpg", { type: "image/jpeg" })],
      },
    });
    fireEvent.click(
      screen.getByRole("button", { name: "Upload and verify selected files" }),
    );
    await screen.findByText("Ready in Creative · not attached");
    fireEvent.click(
      screen.getByRole("button", { name: "Replace selected association" }),
    );
    await screen.findByText("Brand revision changed.");

    profileRevision = 9;
    mediaItems = [savedReplacementImage];
    fireEvent.click(
      screen.getByRole("button", { name: "Reload current library" }),
    );
    await screen.findByText(/The old Brand association is already detached/u);
    expect(screen.getAllByText("General photo").length).toBeGreaterThan(0);
    expect(screen.queryByText("replacement.jpg")).toBeNull();
    expect(
      screen.queryByRole("button", { name: "Finish replacing association" }),
    ).toBeNull();
    expect(
      harness.request.mock.calls.filter(
        ([path, init]) => path.endsWith("/media") && init?.method === "POST",
      ),
    ).toHaveLength(1);
    expect(
      harness.request.mock.calls.filter(
        ([path, init]) =>
          path.endsWith("/link-ready") && init?.method === "DELETE",
      ),
    ).toHaveLength(1);
  });

  it("keeps the old link when capacity blocks attach-first replacement and offers an explicit detach path", async () => {
    setupRequest([savedReadyImage]);
    harness.upload.mockResolvedValue(readyCreativeImage());
    let postAttempts = 0;
    harness.request.mockImplementation(
      async (path: string, init?: RequestInit) => {
        if (path.endsWith("/profile")) return { revision: 7 };
        if (path.includes("/media?") && (!init || init.method === "GET"))
          return { items: [savedReadyImage], nextCursor: null };
        if (path.endsWith("/media") && init?.method === "POST") {
          postAttempts += 1;
          if (postAttempts === 1)
            throw new Error(
              "This media collection allows at most 1 associations.",
            );
          return {
            revision: 9,
            result: [{ id: "link-new", assetId: "asset-new" }],
            replayed: false,
          };
        }
        if (path.endsWith("/link-ready") && init?.method === "DELETE")
          return { revision: 8, result: null, replayed: false };
        throw new Error(`Unexpected request ${init?.method ?? "GET"} ${path}`);
      },
    );
    renderLibrary();
    await screen.findAllByText("General photo");
    fireEvent.click(
      screen.getByRole("button", { name: "Replace association" }),
    );
    fireEvent.change(fileInput(), {
      target: {
        files: [new File(["new"], "replacement.jpg", { type: "image/jpeg" })],
      },
    });
    fireEvent.click(
      screen.getByRole("button", { name: "Upload and verify selected files" }),
    );
    await screen.findByText("Ready in Creative · not attached");
    fireEvent.click(
      screen.getByRole("button", { name: "Replace selected association" }),
    );
    await screen.findByText(
      "This media collection allows at most 1 associations.",
    );
    expect(
      screen.getByRole("button", { name: "Detach from Brand" }),
    ).toBeTruthy();
    expect(
      screen.getByRole("button", {
        name: "Detach old association and keep replacement",
      }),
    ).toBeTruthy();
    expect(postAttempts).toBe(1);

    fireEvent.click(
      screen.getByRole("button", {
        name: "Detach old association and keep replacement",
      }),
    );
    await screen.findByText(
      /The old Brand association is detached\. Its file remains in Creative/u,
    );
    expect(screen.getByText("Ready in Creative · not attached")).toBeTruthy();
    fireEvent.click(
      screen.getByRole("button", { name: "Save 1 Brand association" }),
    );
    await screen.findByText("Ready media associations saved to Brand.");
    expect(postAttempts).toBe(2);
    const posts = harness.request.mock.calls.filter(
      ([path, init]) => path.endsWith("/media") && init?.method === "POST",
    );
    expect(JSON.parse(posts[0]?.[1]?.body as string)).toHaveProperty(
      "expectedRevision",
      7,
    );
    expect(JSON.parse(posts[1]?.[1]?.body as string)).toHaveProperty(
      "expectedRevision",
      8,
    );
    expect(new Headers(posts[1]?.[1]?.headers).get("Idempotency-Key")).not.toBe(
      new Headers(posts[0]?.[1]?.headers).get("Idempotency-Key"),
    );
  });
});

describe("Brand library read and mutation ownership", () => {
  it.each(["success", "failure"])(
    "retires a late %s refresh after detach without restoring its preview or revision",
    async (outcome) => {
      let finishRead!: (value: unknown) => void;
      let failRead!: (error: Error) => void;
      let pages = 0;
      const other = {
        ...savedReadyImage,
        id: "link-other",
        assetId: "asset-other",
      };
      harness.request.mockImplementation(
        async (path: string, init?: RequestInit) => {
          if (path.endsWith("/profile")) return { revision: 7 };
          if (path.includes("/media?")) {
            pages += 1;
            if (pages === 2)
              return new Promise((resolve, reject) => {
                finishRead = resolve;
                failRead = reject;
              });
            return { items: [savedReadyImage, other], nextCursor: null };
          }
          if (init?.method === "DELETE")
            return { revision: 8, result: null, replayed: false };
          throw new Error("Unexpected request");
        },
      );
      renderLibrary();
      await waitForLibraryLoad();
      fireEvent.click(screen.getByRole("button", { name: "Refresh library" }));
      await waitFor(() => expect(finishRead).toBeDefined());
      fireEvent.click(
        screen.getAllByRole("button", { name: "Detach from Brand" })[0],
      );
      await screen.findByText(
        "Brand association removed. The file remains in Creative.",
      );
      await act(async () => {
        if (outcome === "success")
          finishRead({ items: [savedReadyImage, other], nextCursor: null });
        else failRead(new Error("Obsolete read failed"));
      });
      expect(
        screen.getAllByRole("link", { name: "Open private preview" }),
      ).toHaveLength(1);
      expect(screen.queryByText("Obsolete read failed")).toBeNull();
      fireEvent.click(
        screen.getByRole("button", { name: "Detach from Brand" }),
      );
      await waitFor(() => {
        const commands = harness.request.mock.calls.filter(
          ([, init]) => init?.method === "DELETE",
        );
        expect(commands).toHaveLength(2);
        expect(JSON.parse(commands[1][1].body).expectedRevision).toBe(8);
      });
    },
  );

  it("does not start a library refresh while a detach owns the write", async () => {
    let finish!: (value: unknown) => void;
    setupRequest([savedReadyImage]);
    const original = harness.request.getMockImplementation();
    if (!original) throw new Error("Expected the controlled library fixture.");
    harness.request.mockImplementation((path: string, init?: RequestInit) =>
      init?.method === "DELETE"
        ? new Promise((resolve) => {
            finish = resolve;
          })
        : original(path, init),
    );
    renderLibrary();
    await waitForLibraryLoad();
    fireEvent.click(screen.getByRole("button", { name: "Detach from Brand" }));
    const reads = harness.request.mock.calls.length;
    expect(
      (
        screen.getByRole("button", {
          name: "Refresh library",
        }) as HTMLButtonElement
      ).disabled,
    ).toBe(true);
    fireEvent.click(screen.getByRole("button", { name: "Refresh library" }));
    expect(harness.request).toHaveBeenCalledTimes(reads);
    await act(async () =>
      finish({ revision: 8, result: null, replayed: false }),
    );
  });

  it("refuses a fresh list below an acknowledged revision and permits explicit recovery", async () => {
    let currentItems = [savedReadyImage];
    let currentRevision = 7;
    harness.request.mockImplementation(
      async (path: string, init?: RequestInit) => {
        if (path.endsWith("/profile")) return { revision: currentRevision };
        if (path.includes("/media?"))
          return { items: currentItems, nextCursor: null };
        if (init?.method === "DELETE")
          return { revision: 8, result: null, replayed: false };
        throw new Error("Unexpected request");
      },
    );
    renderLibrary();
    await waitForLibraryLoad();
    fireEvent.click(screen.getByRole("button", { name: "Detach from Brand" }));
    await screen.findByText(
      "Brand association removed. The file remains in Creative.",
    );
    fireEvent.click(screen.getByRole("button", { name: "Refresh library" }));
    await waitFor(() =>
      expect(screen.queryByText("Loading saved Brand media…")).toBeNull(),
    );
    expect(
      screen.queryByRole("link", { name: "Open private preview" }),
    ).toBeNull();
    expect(screen.getByRole("alert").textContent).toMatch(/older|changed/iu);
    currentRevision = 8;
    currentItems = [];
    fireEvent.click(screen.getByRole("button", { name: "Refresh library" }));
    await screen.findByText(
      "No media associations saved in this Brand library yet.",
    );
  });

  it.each(["success", "failure"])(
    "ignores old-generation mutation %s follow-ups while a new write is pending",
    async (outcome) => {
      let finishOld!: (value: unknown) => void;
      let failOld!: (error: Error) => void;
      let finishNew!: (value: unknown) => void;
      let writes = 0;
      const notify = vi.fn();
      harness.request.mockImplementation(
        async (path: string, init?: RequestInit) => {
          if (path.endsWith("/profile")) return { revision: 7 };
          if (path.includes("/media?"))
            return { items: [savedReadyImage], nextCursor: null };
          if (init?.method === "DELETE") {
            writes += 1;
            return new Promise((resolve, reject) => {
              if (writes === 1) {
                finishOld = resolve;
                failOld = reject;
              } else finishNew = resolve;
            });
          }
          throw new Error("Unexpected request");
        },
      );
      const view = renderLibrary("photos", notify);
      await waitForLibraryLoad();
      fireEvent.click(
        screen.getByRole("button", { name: "Detach from Brand" }),
      );
      harness.workspace = { ...harness.workspace, generation: 2 };
      view.rerender(<BrandMediaLibrary kind="photos" notify={notify} />);
      await waitForLibraryLoad();
      fireEvent.click(
        screen.getByRole("button", { name: "Detach from Brand" }),
      );
      await waitFor(() => expect(finishNew).toBeDefined());
      await act(async () => {
        if (outcome === "success")
          finishOld({ revision: 8, result: null, replayed: false });
        else failOld(new Error("Old scope failed"));
      });
      expect(notify).not.toHaveBeenCalled();
      expect(screen.queryByText("Old scope failed")).toBeNull();
      expect(
        screen.getByRole("link", { name: "Open private preview" }),
      ).toBeTruthy();
      expect(
        (
          screen.getByRole("button", {
            name: "Detach from Brand",
          }) as HTMLButtonElement
        ).disabled,
      ).toBe(true);
      await act(async () =>
        finishNew({ revision: 8, result: null, replayed: false }),
      );
      expect(notify).toHaveBeenCalledTimes(1);
    },
  );

  it("keeps the newer post-write read loading when an older refresh settles", async () => {
    let finishOld!: (value: unknown) => void;
    let finishNew!: (value: unknown) => void;
    let pages = 0;
    let revision = 7;
    harness.request.mockImplementation(
      async (path: string, init?: RequestInit) => {
        if (path.endsWith("/profile")) return { revision };
        if (path.includes("/media?")) {
          pages += 1;
          if (pages === 2)
            return new Promise((resolve) => {
              finishOld = resolve;
            });
          if (pages === 3)
            return new Promise((resolve) => {
              finishNew = resolve;
            });
          return { items: [savedReadyImage], nextCursor: null };
        }
        if (init?.method === "PATCH") {
          revision = 8;
          return { revision, result: null, replayed: false };
        }
        if (init?.method === "DELETE")
          return { revision: 9, result: null, replayed: false };
        throw new Error("Unexpected request");
      },
    );
    renderLibrary();
    await waitForLibraryLoad();
    fireEvent.click(screen.getByRole("button", { name: "Refresh library" }));
    await waitFor(() => expect(finishOld).toBeDefined());
    fireEvent.change(screen.getByLabelText("Media purpose"), {
      target: { value: "logo" },
    });
    await waitFor(() => expect(finishNew).toBeDefined());
    await act(async () =>
      finishOld({ items: [savedReadyImage], nextCursor: null }),
    );
    expect(screen.getByText("Loading saved Brand media…")).toBeTruthy();
    expect(
      (
        screen.getByRole("button", {
          name: "Detach from Brand",
        }) as HTMLButtonElement
      ).disabled,
    ).toBe(true);
    await act(async () =>
      finishNew({
        items: [{ ...savedReadyImage, usage: "logo" }],
        nextCursor: null,
      }),
    );
    expect(
      (screen.getByLabelText("Media purpose") as HTMLSelectElement).value,
    ).toBe("logo");
    expect(screen.queryByText("Loading saved Brand media…")).toBeNull();
    fireEvent.click(screen.getByRole("button", { name: "Detach from Brand" }));
    await waitFor(() => {
      const command = harness.request.mock.calls.find(
        ([, init]) => init?.method === "DELETE",
      );
      expect(JSON.parse(command?.[1].body).expectedRevision).toBe(8);
    });
  });

  it("retains a staged replacement and exact detach retry after a late old library page", async () => {
    let finishOld!: (value: unknown) => void;
    let pages = 0;
    let revision = 7;
    let deletes = 0;
    harness.upload.mockResolvedValue(readyCreativeImage());
    harness.request.mockImplementation(
      async (path: string, init?: RequestInit) => {
        if (path.endsWith("/profile")) return { revision };
        if (path.includes("/media?")) {
          pages += 1;
          if (pages === 2)
            return new Promise((resolve) => {
              finishOld = resolve;
            });
          return {
            items: revision === 9 ? [savedReplacementImage] : [savedReadyImage],
            nextCursor: null,
          };
        }
        if (init?.method === "POST") {
          revision = 8;
          return { revision, result: [savedReplacementImage], replayed: false };
        }
        if (init?.method === "DELETE") {
          deletes += 1;
          if (deletes === 1) throw new Error("Detach response lost");
          revision = 9;
          return { revision, result: null, replayed: true };
        }
        throw new Error("Unexpected request");
      },
    );
    renderLibrary();
    await waitForLibraryLoad();
    fireEvent.click(screen.getByRole("button", { name: "Refresh library" }));
    await waitFor(() => expect(finishOld).toBeDefined());
    fireEvent.click(
      screen.getByRole("button", { name: "Replace association" }),
    );
    fireEvent.change(fileInput(), {
      target: {
        files: [new File(["new"], "staged.jpg", { type: "image/jpeg" })],
      },
    });
    fireEvent.click(
      screen.getByRole("button", { name: "Upload and verify selected files" }),
    );
    await screen.findByText("Ready in Creative · not attached");
    fireEvent.click(
      screen.getByRole("button", { name: "Replace selected association" }),
    );
    await screen.findByText("Detach response lost");
    await act(async () =>
      finishOld({ items: [savedReadyImage], nextCursor: null }),
    );
    expect(
      screen.getByText("Replacement attached · old association retained"),
    ).toBeTruthy();
    expect(screen.getByText("Detach response lost")).toBeTruthy();
    fireEvent.click(
      screen.getByRole("button", { name: "Finish replacing association" }),
    );
    await screen.findByText(
      "Media association replaced. The previous file remains in Creative.",
    );
    const commands = harness.request.mock.calls.filter(
      ([, init]) => init?.method === "DELETE",
    );
    expect(commands).toHaveLength(2);
    expect(commands[1][1].body).toBe(commands[0][1].body);
    expect(new Headers(commands[1][1].headers).get("Idempotency-Key")).toBe(
      new Headers(commands[0][1].headers).get("Idempotency-Key"),
    );
    expect(
      harness.request.mock.calls.filter(([, init]) => init?.method === "POST"),
    ).toHaveLength(1);
    expect(harness.upload).toHaveBeenCalledTimes(1);
  });
});

describe("reviewed Brand replacement recovery", () => {
  async function stageReplacement(notify = vi.fn()) {
    const view = renderLibrary("photos", notify);
    await waitForLibraryLoad();
    fireEvent.click(
      screen.getByRole("button", { name: "Replace association" }),
    );
    fireEvent.change(fileInput(), {
      target: {
        files: [
          new File(["new"], "reviewed-replacement.jpg", { type: "image/jpeg" }),
        ],
      },
    });
    fireEvent.click(
      screen.getByRole("button", { name: "Upload and verify selected files" }),
    );
    await screen.findByText("Ready in Creative · not attached");
    fireEvent.click(
      screen.getByRole("button", { name: "Replace selected association" }),
    );
    return view;
  }

  it.each([
    "ordinary",
    "old-purpose",
    "new-purpose",
    "unavailable",
    "failed",
    "new-version",
    "old-asset",
    "missing",
  ])(
    "rechecks the exact staged replacement after conflict: %s",
    async (mode) => {
      let revision = 7;
      let items = [savedReadyImage];
      let deletes = 0;
      harness.upload.mockResolvedValue(readyCreativeImage());
      harness.request.mockImplementation(
        async (path: string, init?: RequestInit) => {
          if (path.endsWith("/profile")) return { revision };
          if (path.includes("/media?")) return { items, nextCursor: null };
          if (init?.method === "POST") {
            revision = 8;
            items = [savedReadyImage, savedReplacementImage];
            return {
              revision,
              result: [savedReplacementImage],
              replayed: false,
            };
          }
          if (init?.method === "DELETE") {
            deletes += 1;
            if (deletes === 1) {
              revision = 9;
              if (mode === "old-purpose")
                items = [
                  { ...savedReadyImage, usage: "logo" },
                  savedReplacementImage,
                ];
              if (mode === "new-purpose")
                items = [
                  savedReadyImage,
                  { ...savedReplacementImage, usage: "logo" },
                ];
              if (mode === "unavailable")
                items = [
                  savedReadyImage,
                  { ...savedUnavailable, id: savedReplacementImage.id },
                ];
              if (mode === "failed")
                items = [
                  savedReadyImage,
                  {
                    ...savedReplacementImage,
                    availability: "failed",
                    previewUrl: null,
                  },
                ];
              if (mode === "new-version")
                items = [
                  savedReadyImage,
                  { ...savedReplacementImage, assetVersion: "4" },
                ];
              if (mode === "old-asset")
                items = [
                  { ...savedReadyImage, assetId: "different-old-asset" },
                  savedReplacementImage,
                ];
              if (mode === "missing") items = [savedReadyImage];
              throw Object.assign(new Error("Brand revision changed."), {
                status: 409,
                code: "CONFLICT",
              });
            }
            items = [savedReplacementImage];
            return { revision: ++revision, result: null, replayed: false };
          }
          throw Error("Unexpected request");
        },
      );
      await stageReplacement();
      await screen.findByText("Brand revision changed.");
      fireEvent.click(
        screen.getByRole("button", { name: "Reload current library" }),
      );
      await waitFor(() =>
        expect(screen.queryByText("Loading saved Brand media…")).toBeNull(),
      );
      const finish = screen.queryByRole("button", {
        name: "Finish replacing association",
      });
      if (mode === "ordinary") {
        expect(finish).toHaveProperty("disabled", false);
        if (finish) fireEvent.click(finish);
        await screen.findByText(
          "Media association replaced. The previous file remains in Creative.",
        );
        expect(deletes).toBe(2);
      } else {
        expect(!finish || (finish as HTMLButtonElement).disabled).toBe(true);
        if (finish) fireEvent.click(finish);
        expect(deletes).toBe(1);
        expect(items.some((item) => item.id === savedReadyImage.id)).toBe(true);
        if (mode !== "missing") {
          // A later explicit read of the original reviewed identities/readiness
          // permits continuation; the failed validation never deletes either link.
          revision = 10;
          items = [savedReadyImage, savedReplacementImage];
          fireEvent.click(
            screen.getByRole("button", { name: "Refresh library" }),
          );
          await waitFor(() =>
            expect(
              screen.getByRole("button", {
                name: "Finish replacing association",
              }),
            ).toHaveProperty("disabled", false),
          );
          fireEvent.click(
            screen.getByRole("button", {
              name: "Finish replacing association",
            }),
          );
          await screen.findByText(
            "Media association replaced. The previous file remains in Creative.",
          );
          expect(deletes).toBe(2);
          const commands = harness.request.mock.calls.filter(
            ([, init]) => init?.method === "DELETE",
          );
          expect(JSON.parse(commands[1][1].body).expectedRevision).toBe(10);
        }
      }
      expect(
        harness.request.mock.calls.filter(
          ([, init]) => init?.method === "POST",
        ),
      ).toHaveLength(1);
      expect(harness.upload).toHaveBeenCalledTimes(1);
    },
  );

  it.each(["retry-first", "refresh-committed", "refresh-not-committed"])(
    "retains exact uncertain replacement attachment after %s",
    async (mode) => {
      let revision = 7;
      let items = [savedReadyImage];
      let posts = 0;
      harness.upload.mockResolvedValue(readyCreativeImage());
      harness.request.mockImplementation(
        async (path: string, init?: RequestInit) => {
          if (path.endsWith("/profile")) return { revision };
          if (path.includes("/media?")) return { items, nextCursor: null };
          if (init?.method === "POST") {
            posts += 1;
            if (posts === 1) {
              if (mode !== "refresh-not-committed") {
                revision = 8;
                items = [savedReadyImage, savedReplacementImage];
              }
              throw Error("Attachment response lost");
            }
            revision = 8;
            items = [savedReadyImage, savedReplacementImage];
            return {
              revision,
              result: [savedReplacementImage],
              replayed: true,
            };
          }
          if (init?.method === "DELETE") {
            revision = 9;
            items = [savedReplacementImage];
            return { revision, result: null, replayed: false };
          }
          throw Error("Unexpected request");
        },
      );
      await stageReplacement();
      await screen.findByText("Attachment response lost");
      if (mode !== "retry-first") {
        fireEvent.click(
          screen.getByRole("button", { name: "Refresh library" }),
        );
        await waitFor(() =>
          expect(screen.queryByText("Loading saved Brand media…")).toBeNull(),
        );
      }
      expect(screen.getByText("reviewed-replacement.jpg")).toBeTruthy();
      expect(
        screen.getByRole("button", { name: "Replace selected association" }),
      ).toHaveProperty("disabled", false);
      fireEvent.click(
        screen.getByRole("button", { name: "Replace selected association" }),
      );
      await screen.findByText(
        "Media association replaced. The previous file remains in Creative.",
      );
      const commands = harness.request.mock.calls.filter(
        ([, init]) => init?.method === "POST",
      );
      expect(commands).toHaveLength(2);
      expect(commands[1][1].body).toBe(commands[0][1].body);
      expect(new Headers(commands[1][1].headers).get("Idempotency-Key")).toBe(
        new Headers(commands[0][1].headers).get("Idempotency-Key"),
      );
      const deletion = harness.request.mock.calls.find(
        ([, init]) => init?.method === "DELETE",
      );
      expect(JSON.parse(deletion?.[1].body).expectedRevision).toBe(8);
      expect(harness.upload).toHaveBeenCalledTimes(1);
    },
  );

  it.each(["old-asset", "new-failed", "read-failed"])(
    "keeps the original replacement review authoritative after uncertain attachment: %s",
    async (mode) => {
      let revision = 7;
      let items = [savedReadyImage];
      let posts = 0;
      let failReads = false;
      harness.upload.mockResolvedValue(readyCreativeImage());
      harness.request.mockImplementation(
        async (path: string, init?: RequestInit) => {
          if (path.endsWith("/profile")) {
            if (failReads) throw Error("Current replacement read failed");
            return { revision };
          }
          if (path.includes("/media?")) return { items, nextCursor: null };
          if (init?.method === "POST") {
            posts += 1;
            if (posts === 1) {
              revision = 8;
              items = [savedReadyImage, savedReplacementImage];
              throw Error("Unknown attachment outcome");
            }
            return {
              revision: 8,
              result: [savedReplacementImage],
              replayed: true,
            };
          }
          if (init?.method === "DELETE") {
            items = [savedReplacementImage];
            return { revision: ++revision, result: null, replayed: false };
          }
          throw Error("Unexpected request");
        },
      );
      await stageReplacement();
      await screen.findByText("Unknown attachment outcome");
      if (mode === "old-asset") {
        revision = 9;
        items = [
          { ...savedReadyImage, assetId: "changed-old-asset" },
          savedReplacementImage,
        ];
      }
      if (mode === "new-failed")
        items = [
          savedReadyImage,
          {
            ...savedReplacementImage,
            availability: "failed",
            previewUrl: null,
          },
        ];
      fireEvent.click(screen.getByRole("button", { name: "Refresh library" }));
      await waitFor(() =>
        expect(screen.queryByText("Loading saved Brand media…")).toBeNull(),
      );
      if (mode === "read-failed") failReads = true;
      fireEvent.click(
        screen.getByRole("button", { name: "Replace selected association" }),
      );
      await waitFor(() =>
        expect(
          harness.request.mock.calls.filter(
            ([, init]) => init?.method === "POST",
          ),
        ).toHaveLength(2),
      );
      await waitFor(() =>
        expect(
          screen.queryByRole("button", { name: "Saving associations…" }),
        ).toBeNull(),
      );
      expect(
        harness.request.mock.calls.filter(
          ([, init]) => init?.method === "DELETE",
        ),
      ).toHaveLength(0);
      expect(
        screen.getByRole("button", { name: "Finish replacing association" }),
      ).toHaveProperty("disabled", true);
      const commands = harness.request.mock.calls.filter(
        ([, init]) => init?.method === "POST",
      );
      expect(commands[1][1].body).toBe(commands[0][1].body);
      expect(new Headers(commands[1][1].headers).get("Idempotency-Key")).toBe(
        new Headers(commands[0][1].headers).get("Idempotency-Key"),
      );
      expect(harness.upload).toHaveBeenCalledTimes(1);
      failReads = false;
      revision = 11;
      items = [savedReadyImage, savedReplacementImage];
      fireEvent.click(screen.getByRole("button", { name: "Refresh library" }));
      await waitFor(() =>
        expect(
          screen.getByRole("button", { name: "Finish replacing association" }),
        ).toHaveProperty("disabled", false),
      );
      fireEvent.click(
        screen.getByRole("button", { name: "Finish replacing association" }),
      );
      await screen.findByText(
        "Media association replaced. The previous file remains in Creative.",
      );
      expect(
        harness.request.mock.calls.filter(
          ([, init]) => init?.method === "POST",
        ),
      ).toHaveLength(2);
      const deletion = harness.request.mock.calls.find(
        ([, init]) => init?.method === "DELETE",
      );
      expect(JSON.parse(deletion?.[1].body).expectedRevision).toBe(11);
    },
  );

  it.each(["success", "failure"])(
    "ignores old-scope replacement replay readback %s",
    async (outcome) => {
      let posts = 0;
      let finish!: (value: unknown) => void;
      let fail!: (error: Error) => void;
      harness.upload.mockResolvedValue(readyCreativeImage());
      harness.request.mockImplementation(
        async (path: string, init?: RequestInit) => {
          if (path.endsWith("/profile")) {
            if (harness.workspace.generation === 1 && posts === 2)
              return new Promise((resolve, reject) => {
                finish = resolve;
                fail = reject;
              });
            return { revision: 7 };
          }
          if (path.includes("/media?"))
            return {
              items:
                harness.workspace.generation === 1 ? [savedReadyImage] : [],
              nextCursor: null,
            };
          if (init?.method === "POST") {
            if (++posts === 1) throw Error("Unknown attachment outcome");
            return {
              revision: 8,
              result: [savedReplacementImage],
              replayed: true,
            };
          }
          throw Error("Unexpected request");
        },
      );
      const notify = vi.fn();
      const view = await stageReplacement(notify);
      await screen.findByText("Unknown attachment outcome");
      fireEvent.click(
        screen.getByRole("button", { name: "Replace selected association" }),
      );
      await waitFor(() => expect(finish).toBeDefined());
      harness.workspace = {
        ...harness.workspace,
        actorId: "actor-b",
        generation: 2,
      };
      view.rerender(<BrandMediaLibrary kind="photos" notify={notify} />);
      await screen.findByText(
        "No media associations saved in this Brand library yet.",
      );
      await act(async () => {
        if (outcome === "success") finish({ revision: 8 });
        else fail(Error("Old replacement read failed"));
      });
      expect(screen.queryByText("reviewed-replacement.jpg")).toBeNull();
      expect(
        screen.queryByRole("link", { name: "Open private preview" }),
      ).toBeNull();
      expect(screen.queryByText("Old replacement read failed")).toBeNull();
      expect(
        harness.request.mock.calls.filter(
          ([, init]) => init?.method === "DELETE",
        ),
      ).toHaveLength(0);
      expect(notify).not.toHaveBeenCalled();
      expect(
        (
          screen.getByRole("button", {
            name: "Refresh library",
          }) as HTMLButtonElement
        ).disabled,
      ).toBe(false);
    },
  );

  it("keeps the original association while the user explicitly removes an unusable replacement", async () => {
    let revision = 7;
    let items = [savedReadyImage];
    let deletes = 0;
    harness.upload.mockResolvedValue(readyCreativeImage());
    harness.request.mockImplementation(
      async (path: string, init?: RequestInit) => {
        if (path.endsWith("/profile")) return { revision };
        if (path.includes("/media?")) return { items, nextCursor: null };
        if (init?.method === "POST") {
          revision = 8;
          items = [savedReadyImage, savedReplacementImage];
          return { revision, result: [savedReplacementImage], replayed: false };
        }
        if (init?.method === "DELETE") {
          deletes += 1;
          if (deletes === 1) {
            revision = 9;
            items = [
              savedReadyImage,
              { ...savedUnavailable, id: savedReplacementImage.id },
            ];
            throw Object.assign(Error("Brand revision changed."), {
              code: "CONFLICT",
              status: 409,
            });
          }
          expect(path).toMatch(/link-new$/);
          items = [savedReadyImage];
          return { revision: ++revision, result: null, replayed: false };
        }
        throw Error("Unexpected request");
      },
    );
    await stageReplacement();
    await screen.findByText("Brand revision changed.");
    fireEvent.click(
      screen.getByRole("button", { name: "Reload current library" }),
    );
    await waitFor(() =>
      expect(
        screen.getByRole("button", { name: "Finish replacing association" }),
      ).toHaveProperty("disabled", true),
    );
    await screen.findByText("unavailable · missing in Creative");
    const detach = screen
      .getAllByRole("button", { name: "Detach from Brand" })
      .find((button) => !(button as HTMLButtonElement).disabled);
    expect(detach).toBeDefined();
    if (detach) fireEvent.click(detach);
    await screen.findByText(
      "Brand association removed. The file remains in Creative.",
    );
    fireEvent.click(screen.getByRole("button", { name: "Refresh library" }));
    await screen.findByText(/The replacement association is no longer saved/);
    fireEvent.click(screen.getByRole("button", { name: "Remove selection" }));
    fireEvent.click(screen.getByRole("button", { name: "Cancel replacement" }));
    expect(
      screen.getByRole("button", { name: "Replace association" }),
    ).toBeTruthy();
    expect(
      screen.getByRole("link", { name: "Open private preview" }),
    ).toBeTruthy();
    expect(items).toEqual([savedReadyImage]);
    expect(deletes).toBe(2);
    expect(
      harness.request.mock.calls.filter(([, init]) => init?.method === "POST"),
    ).toHaveLength(1);
    expect(harness.upload).toHaveBeenCalledTimes(1);
  });

  it("keeps an old replacement receipt separate from current state when readback fails", async () => {
    let revision = 7;
    let items = [savedReadyImage];
    let posts = 0;
    let outage = false;
    const notify = vi.fn();
    harness.upload.mockResolvedValue(readyCreativeImage());
    harness.request.mockImplementation(
      async (path: string, init?: RequestInit) => {
        if (path.endsWith("/profile")) return { revision };
        if (path.includes("/media?")) {
          if (outage) throw Error("Unable to reload current links");
          return { items, nextCursor: null };
        }
        if (init?.method === "POST") {
          if (++posts === 1) {
            revision = 10;
            items = [];
            throw Error("Lost original attachment");
          }
          outage = true;
          return {
            revision: 8,
            result: [savedReplacementImage],
            replayed: true,
          };
        }
        throw Error("Unexpected request");
      },
    );
    await stageReplacement(notify);
    await screen.findByText("Lost original attachment");
    fireEvent.click(screen.getByRole("button", { name: "Refresh library" }));
    await screen.findByRole("button", { name: "Stop replacement review" });
    fireEvent.click(
      screen.getByRole("button", { name: "Replace selected association" }),
    );
    await screen.findByText("Unable to reload current links");
    expect(
      screen.getByText(
        "Replacement receipt recovered · current associations unverified",
      ),
    ).toBeTruthy();
    expect(
      screen.queryByText(
        /old association retained|previous Brand association is retained/i,
      ),
    ).toBeNull();
    expect(
      screen.getByRole("button", { name: "Finish replacing association" }),
    ).toHaveProperty("disabled", true);
    outage = false;
    fireEvent.click(screen.getByRole("button", { name: "Refresh library" }));
    await screen.findByText(/ready to attach again/);
    expect(
      screen.getByRole("button", { name: "Save 1 Brand association" }),
    ).toHaveProperty("disabled", false);
    expect(posts).toBe(2);
    expect(
      harness.request.mock.calls.filter(
        ([, init]) => init?.method === "DELETE",
      ),
    ).toHaveLength(0);
    expect(notify).not.toHaveBeenCalled();
  });

  it.each(["remaining", "all-removed", "never-committed"])(
    "recovers exact attachment or safely exits when the original disappears: %s",
    async (mode) => {
      let revision = 7;
      let items = [savedReadyImage];
      let posts = 0;
      harness.upload.mockResolvedValue(readyCreativeImage());
      harness.request.mockImplementation(
        async (path: string, init?: RequestInit) => {
          if (path.endsWith("/profile")) return { revision };
          if (path.includes("/media?")) return { items, nextCursor: null };
          if (init?.method === "POST") {
            posts += 1;
            if (posts === 1) {
              revision = mode === "all-removed" ? 10 : 9;
              items = mode === "remaining" ? [savedReplacementImage] : [];
              throw Error("Unknown orphaned attachment");
            }
            if (mode === "never-committed")
              throw Object.assign(Error("Brand revision changed."), {
                code: "CONFLICT",
                status: 409,
              });
            return {
              revision: 8,
              result: [savedReplacementImage],
              replayed: true,
            };
          }
          throw Error(
            "No DELETE or other effect is authorized by this fixture",
          );
        },
      );
      await stageReplacement();
      await screen.findByText("Unknown orphaned attachment");
      fireEvent.click(screen.getByRole("button", { name: "Refresh library" }));
      await waitFor(() =>
        expect(screen.queryByText("Loading saved Brand media…")).toBeNull(),
      );
      expect(screen.queryByText("Ready in Creative · not attached")).toBeNull();
      expect(
        screen.getByText("Ready in Creative · attachment outcome unconfirmed"),
      ).toBeTruthy();
      expect(
        screen.getByRole("button", { name: "Stop replacement review" }),
      ).toHaveProperty("disabled", false);
      fireEvent.click(
        screen.getByRole("button", { name: "Replace selected association" }),
      );
      await waitFor(() =>
        expect(
          harness.request.mock.calls.filter(
            ([, init]) => init?.method === "POST",
          ),
        ).toHaveLength(2),
      );
      await waitFor(() =>
        expect(
          screen.queryByRole("button", { name: "Saving associations…" }),
        ).toBeNull(),
      );
      const commands = harness.request.mock.calls.filter(
        ([, init]) => init?.method === "POST",
      );
      expect(commands[1][1].body).toBe(commands[0][1].body);
      expect(new Headers(commands[1][1].headers).get("Idempotency-Key")).toBe(
        new Headers(commands[0][1].headers).get("Idempotency-Key"),
      );
      expect(
        harness.request.mock.calls.filter(
          ([, init]) => init?.method === "DELETE",
        ),
      ).toHaveLength(0);
      expect(
        screen.queryByText(
          "Replacement media must keep the saved association's purpose.",
        ),
      ).toBeNull();
      if (mode === "never-committed") {
        fireEvent.click(
          screen.getByRole("button", { name: "Remove selection" }),
        );
        expect(
          screen.queryByRole("button", {
            name: "Replace selected association",
          }),
        ).toBeNull();
        expect(
          screen.queryByRole("button", { name: "Stop replacement review" }),
        ).toBeNull();
      }
      expect(
        screen.queryByRole("button", { name: "Replace selected association" }),
      ).toBeNull();
      expect(harness.upload).toHaveBeenCalledTimes(1);
    },
  );

  it.each([
    ["stop", "asset-later"],
    ["remove", "asset-later"],
    ["stop", "asset-new"],
    ["remove", "asset-new"],
  ])(
    "restores ordinary attachment without remount after explicit local orphan recovery: %s with %s",
    async (action, assetId) => {
      let revision = 7;
      let items = [savedReadyImage];
      let posts = 0;
      harness.upload.mockResolvedValue(readyCreativeImage());
      harness.request.mockImplementation(
        async (path: string, init?: RequestInit) => {
          if (path.endsWith("/profile")) return { revision };
          if (path.includes("/media?")) return { items, nextCursor: null };
          if (init?.method === "POST") {
            if (++posts === 1) {
              revision = 9;
              items = [];
              throw Error("Unknown orphaned attachment");
            }
            items = [
              {
                ...savedReplacementImage,
                id: "link-later",
                assetId,
              },
            ];
            return { revision: ++revision, result: items, replayed: false };
          }
          throw Error("Unexpected request");
        },
      );
      await stageReplacement();
      await screen.findByText("Unknown orphaned attachment");
      fireEvent.click(screen.getByRole("button", { name: "Refresh library" }));
      await waitFor(() =>
        expect(screen.queryByText("Loading saved Brand media…")).toBeNull(),
      );
      fireEvent.click(
        screen.getByRole("button", {
          name:
            action === "stop" ? "Stop replacement review" : "Remove selection",
        }),
      );
      expect(
        screen.queryByRole("button", { name: "Replace selected association" }),
      ).toBeNull();
      expect(screen.queryByText("reviewed-replacement.jpg")).toBeNull();
      expect(
        harness.request.mock.calls.filter(
          ([, init]) => init?.method === "POST",
        ),
      ).toHaveLength(1);
      expect(
        harness.request.mock.calls.filter(
          ([, init]) => init?.method === "DELETE",
        ),
      ).toHaveLength(0);
      harness.upload.mockResolvedValue({
        ...readyCreativeImage(),
        id: assetId,
      });
      fireEvent.change(fileInput(), {
        target: {
          files: [new File(["later"], "later.jpg", { type: "image/jpeg" })],
        },
      });
      fireEvent.click(
        screen.getByRole("button", {
          name: "Upload and verify selected files",
        }),
      );
      await screen.findByText("Ready in Creative · not attached");
      fireEvent.click(
        screen.getByRole("button", { name: "Save 1 Brand association" }),
      );
      await screen.findByText("Ready media associations saved to Brand.");
      expect(posts).toBe(2);
      const commands = harness.request.mock.calls.filter(
        ([, init]) => init?.method === "POST",
      );
      expect(JSON.parse(commands[1][1].body).expectedRevision).toBe(9);
      expect(
        new Headers(commands[1][1].headers).get("Idempotency-Key"),
      ).not.toBe(new Headers(commands[0][1].headers).get("Idempotency-Key"));
      expect(
        harness.request.mock.calls.filter(
          ([, init]) => init?.method === "DELETE",
        ),
      ).toHaveLength(0);
    },
  );

  it("does not infer a missing replacement target from a failed library read", async () => {
    let failRead = false;
    harness.upload.mockResolvedValue(readyCreativeImage());
    harness.request.mockImplementation(
      async (path: string, init?: RequestInit) => {
        if (path.endsWith("/profile")) return { revision: 7 };
        if (path.includes("/media?")) {
          if (failRead) throw Error("Library read unavailable");
          return { items: [savedReadyImage], nextCursor: null };
        }
        if (init?.method === "POST") throw Error("Attachment outcome unknown");
        throw Error("Unexpected request");
      },
    );
    await stageReplacement();
    await screen.findByText("Attachment outcome unknown");
    failRead = true;
    fireEvent.click(screen.getByRole("button", { name: "Refresh library" }));
    await screen.findByText("Library read unavailable");
    expect(
      screen.queryByRole("button", { name: "Stop replacement review" }),
    ).toBeNull();
    expect(screen.getByText("reviewed-replacement.jpg")).toBeTruthy();
    expect(
      screen.getByText("Ready in Creative · attachment outcome unconfirmed"),
    ).toBeTruthy();
    expect(
      harness.request.mock.calls.filter(([, init]) => init?.method === "POST"),
    ).toHaveLength(1);
    expect(
      harness.request.mock.calls.filter(
        ([, init]) => init?.method === "DELETE",
      ),
    ).toHaveLength(0);
  });

  it.each(["success", "failure"])(
    "ignores stale orphan read %s across actor and generation change",
    async (outcome) => {
      let pages = 0;
      let finish!: (value: unknown) => void;
      let fail!: (error: Error) => void;
      harness.upload.mockResolvedValue(readyCreativeImage());
      harness.request.mockImplementation(
        async (path: string, init?: RequestInit) => {
          if (path.endsWith("/profile"))
            return { revision: harness.workspace.generation === 1 ? 7 : 1 };
          if (path.includes("/media?")) {
            if (harness.workspace.generation === 2)
              return { items: [], nextCursor: null };
            if (++pages === 2)
              return new Promise((resolve, reject) => {
                finish = resolve;
                fail = reject;
              });
            return { items: [savedReadyImage], nextCursor: null };
          }
          if (init?.method === "POST")
            throw Error("Attachment outcome unknown");
          throw Error("Unexpected request");
        },
      );
      const view = await stageReplacement();
      await screen.findByText("Attachment outcome unknown");
      fireEvent.click(screen.getByRole("button", { name: "Refresh library" }));
      await waitFor(() => expect(finish).toBeDefined());
      harness.workspace = {
        ...harness.workspace,
        actorId: "actor-b",
        generation: 2,
      };
      view.rerender(<BrandMediaLibrary kind="photos" notify={vi.fn()} />);
      await screen.findByText(
        "No media associations saved in this Brand library yet.",
      );
      await act(async () => {
        if (outcome === "success") finish({ items: [], nextCursor: null });
        else fail(Error("Old orphan read failed"));
      });
      expect(
        screen.queryByRole("button", { name: "Stop replacement review" }),
      ).toBeNull();
      expect(screen.queryByText("reviewed-replacement.jpg")).toBeNull();
      expect(screen.queryByText("Old orphan read failed")).toBeNull();
      expect(
        screen.queryByText(/The original association is no longer saved/),
      ).toBeNull();
      expect(
        harness.request.mock.calls.filter(
          ([, init]) => init?.method === "DELETE",
        ),
      ).toHaveLength(0);
    },
  );
});
