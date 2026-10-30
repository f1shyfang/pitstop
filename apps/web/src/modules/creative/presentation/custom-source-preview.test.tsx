// @vitest-environment jsdom

import {
  cleanup,
  fireEvent,
  render,
  screen,
  waitFor,
} from "@testing-library/react";
import type React from "react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import {
  CustomSourcePreview,
  parseCustomSource,
} from "./custom-source-preview";

const mocks = vi.hoisted(() => ({
  auth: { sessionId: "session-a", isLoaded: true, isSignedIn: true },
  workspace: {
    status: "ready",
    id: "workspace-a",
    actorId: "actor-a",
    generation: 1,
  },
}));
vi.mock("@clerk/nextjs", () => ({ useAuth: () => mocks.auth }));
vi.mock("@/modules/creative/client/workspace-client", () => ({
  useWorkspace: () => mocks.workspace,
  workspaceScopeKey: (workspace: {
    id: string;
    actorId: string;
    generation: number;
  }) => JSON.stringify([workspace.actorId, workspace.id, workspace.generation]),
}));
vi.mock("next/image", () => ({
  default: (props: React.ComponentProps<"img"> & { unoptimized?: boolean }) => {
    const { unoptimized: _unoptimized, ...img } = props;
    // biome-ignore lint/performance/noImgElement: Test adapter exposes the mocked next/image as a DOM image.
    return <img {...img} alt={String(img.alt ?? "")} />;
  },
}));

type AccessResult = { url: string };
const deferred = <T,>() => {
  let resolve!: (value: T) => void;
  let reject!: (error: unknown) => void;
  const promise = new Promise<T>((yes, no) => {
    resolve = yes;
    reject = no;
  });
  return { promise, resolve, reject };
};
function input(modeKey: "image" | "video", assetId = "media-a", version = 4) {
  return { modeKey, media: [{ assetId, version }] };
}
function apiWith(request: ReturnType<typeof vi.fn>) {
  return { request, isCurrent: () => true } as never;
}

beforeEach(() => {
  mocks.auth.sessionId = "session-a";
  mocks.auth.isLoaded = true;
  mocks.auth.isSignedIn = true;
  mocks.workspace.status = "ready";
  mocks.workspace.id = "workspace-a";
  mocks.workspace.actorId = "actor-a";
  mocks.workspace.generation = 1;
});
afterEach(cleanup);

describe("Custom saved-source preview", () => {
  it("accepts exactly one exact positive media version and rejects malformed or legacy multi-source drafts", () => {
    expect(
      parseCustomSource({ media: [{ assetId: "media-a", version: 3 }] }),
    ).toEqual([{ assetId: "media-a", version: 3 }]);
    expect(
      parseCustomSource({ media: [{ assetId: "media-a", version: 0 }] }),
    ).toBeNull();
    expect(
      parseCustomSource({ media: [{ assetId: "", version: 1 }] }),
    ).toBeNull();
    expect(
      parseCustomSource({ media: [{ assetId: "media-a", version: 1.5 }] }),
    ).toBeNull();
    expect(
      parseCustomSource({
        media: [
          { assetId: "media-a", version: 1 },
          { assetId: "media-b", version: 1 },
        ],
      }),
    ).toBeNull();
  });

  it("requests the authorized exact version and renders an image from the returned read URL", async () => {
    const request = vi
      .fn()
      .mockResolvedValue({ url: "https://private.example/read" });
    render(
      <CustomSourcePreview
        api={apiWith(request)}
        input={input("image")}
        creativeId="creative-a"
        variantId="variant-a"
      />,
    );
    const image = await screen.findByRole("img", {
      name: "Saved Custom source",
    });
    expect(image.getAttribute("src")).toBe("https://private.example/read");
    expect(request).toHaveBeenCalledTimes(1);
    const [path, init] = request.mock.calls[0];
    expect(path).toBe(
      "/api/workspaces/:workspaceId/creative/media/media-a/access?version=4",
    );
    expect(init.signal).toBeInstanceOf(AbortSignal);
  });

  it("uses video presentation for a video source and keeps its media kind", async () => {
    const request = vi
      .fn()
      .mockResolvedValue({ url: "https://private.example/clip" });
    render(
      <CustomSourcePreview
        api={apiWith(request)}
        input={input("video", "video-a", 8)}
        creativeId="creative-a"
        variantId="variant-a"
      />,
    );
    await waitFor(() =>
      expect(document.querySelector("video")?.getAttribute("src")).toBe(
        "https://private.example/clip",
      ),
    );
    expect(request.mock.calls[0][0]).toBe(
      "/api/workspaces/:workspaceId/creative/media/video-a/access?version=8",
    );
  });

  it("shows denied or unavailable access and retries using a fresh authorized read", async () => {
    const request = vi
      .fn()
      .mockRejectedValueOnce(new Error("Media version is unavailable."))
      .mockResolvedValueOnce({ url: "https://private.example/refreshed" });
    render(
      <CustomSourcePreview
        api={apiWith(request)}
        input={input("video", "media-denied", 2)}
        creativeId="creative-a"
        variantId="variant-a"
      />,
    );
    expect((await screen.findByRole("alert")).textContent).toContain(
      "Media version is unavailable.",
    );
    fireEvent.click(screen.getByRole("button", { name: "Retry preview" }));
    await waitFor(() =>
      expect(document.querySelector("video")?.getAttribute("src")).toBe(
        "https://private.example/refreshed",
      ),
    );
    expect(request).toHaveBeenCalledTimes(2);
    expect(request.mock.calls[1][0]).toBe(
      "/api/workspaces/:workspaceId/creative/media/media-denied/access?version=2",
    );
  });

  it("refreshes an expired read and replaces the old signed URL", async () => {
    const request = vi
      .fn()
      .mockResolvedValueOnce({ url: "https://private.example/expired" })
      .mockResolvedValueOnce({ url: "https://private.example/refreshed" });
    render(
      <CustomSourcePreview
        api={apiWith(request)}
        input={input("image")}
        creativeId="creative-a"
        variantId="variant-a"
      />,
    );
    expect(
      (
        await screen.findByRole("img", { name: "Saved Custom source" })
      ).getAttribute("src"),
    ).toBe("https://private.example/expired");
    fireEvent.click(
      screen.getByRole("button", { name: "Refresh source access" }),
    );
    await waitFor(() =>
      expect(
        screen
          .getByRole("img", { name: "Saved Custom source" })
          .getAttribute("src"),
      ).toBe("https://private.example/refreshed"),
    );
    expect(request).toHaveBeenCalledTimes(2);
    expect(request.mock.calls[1][0]).toBe(request.mock.calls[0][0]);
  });

  it("keeps an authorized image decode failure visible", async () => {
    const request = vi
      .fn()
      .mockResolvedValue({ url: "https://private.example/broken-image" });
    render(
      <CustomSourcePreview
        api={apiWith(request)}
        input={input("image")}
        creativeId="creative-a"
        variantId="variant-a"
      />,
    );
    const image = await screen.findByRole("img", {
      name: "Saved Custom source",
    });
    fireEvent.error(image);
    expect((await screen.findByRole("alert")).textContent).toContain(
      "authorized image could not be decoded",
    );
    expect(request).toHaveBeenCalledTimes(1);
  });

  it("does not call access for malformed or legacy multi-source drafts", async () => {
    const request = vi.fn();
    const legacy = {
      modeKey: "image",
      media: [
        { assetId: "a", version: 1 },
        { assetId: "b", version: 2 },
      ],
    };
    render(
      <CustomSourcePreview
        api={apiWith(request)}
        input={legacy}
        creativeId="creative-a"
        variantId="variant-a"
      />,
    );
    expect((await screen.findByRole("alert")).textContent).toContain(
      "unsupported or missing source reference",
    );
    expect(request).not.toHaveBeenCalled();
  });

  it("refuses a source whose persisted mode disagrees with the creative mode", async () => {
    const request = vi.fn();
    render(
      <CustomSourcePreview
        api={apiWith(request)}
        input={input("image")}
        creativeId="creative-a"
        variantId="variant-a"
        expectedMode="video"
      />,
    );
    expect((await screen.findByRole("alert")).textContent).toContain(
      "does not match its creative",
    );
    expect(request).not.toHaveBeenCalled();
  });

  it("withholds an old URL while the selected variant changes and ignores its late success", async () => {
    const first = deferred<AccessResult>();
    const request = vi
      .fn()
      .mockImplementationOnce(() => first.promise)
      .mockResolvedValueOnce({ url: "https://private.example/variant-b" });
    const props = {
      api: apiWith(request),
      input: input("image"),
      creativeId: "creative-a",
    };
    const view = render(
      <CustomSourcePreview {...props} variantId="variant-a" />,
    );
    await waitFor(() => expect(request).toHaveBeenCalledTimes(1));
    view.rerender(<CustomSourcePreview {...props} variantId="variant-b" />);
    expect(
      (
        await screen.findByRole("img", { name: "Saved Custom source" })
      ).getAttribute("src"),
    ).toBe("https://private.example/variant-b");
    first.resolve({ url: "https://private.example/stale-variant-a" });
    await waitFor(() =>
      expect(
        screen
          .getByRole("img", { name: "Saved Custom source" })
          .getAttribute("src"),
      ).toBe("https://private.example/variant-b"),
    );
    expect(
      screen
        .queryByRole("img", { name: "Saved Custom source" })
        ?.getAttribute("src"),
    ).not.toContain("stale-variant-a");
  });

  it("invalidates an in-flight access request when the same Clerk user replaces session", async () => {
    const stale = deferred<AccessResult>();
    const request = vi
      .fn()
      .mockImplementationOnce(() => stale.promise)
      .mockResolvedValueOnce({ url: "https://private.example/new-session" });
    const props = {
      api: apiWith(request),
      input: input("image"),
      creativeId: "creative-a",
      variantId: "variant-a",
    };
    const view = render(<CustomSourcePreview {...props} />);
    await waitFor(() => expect(request).toHaveBeenCalledTimes(1));
    mocks.auth.sessionId = "session-b";
    view.rerender(<CustomSourcePreview {...props} />);
    expect(
      (
        await screen.findByRole("img", { name: "Saved Custom source" })
      ).getAttribute("src"),
    ).toBe("https://private.example/new-session");
    stale.reject(new Error("old session denied"));
    await waitFor(() => expect(screen.queryByRole("alert")).toBeNull());
    expect(request).toHaveBeenCalledTimes(2);
  });

  it("hides an old preview immediately when workspace identity changes", async () => {
    const stale = deferred<AccessResult>();
    const request = vi
      .fn()
      .mockImplementationOnce(() => stale.promise)
      .mockResolvedValueOnce({ url: "https://private.example/new-workspace" });
    const props = {
      api: apiWith(request),
      input: input("image"),
      creativeId: "creative-a",
      variantId: "variant-a",
    };
    const view = render(<CustomSourcePreview {...props} />);
    await waitFor(() => expect(request).toHaveBeenCalledTimes(1));
    mocks.workspace.id = "workspace-b";
    view.rerender(<CustomSourcePreview {...props} />);
    expect(
      (
        await screen.findByRole("img", { name: "Saved Custom source" })
      ).getAttribute("src"),
    ).toBe("https://private.example/new-workspace");
    stale.resolve({ url: "https://private.example/old-workspace" });
    await waitFor(() =>
      expect(
        screen
          .getByRole("img", { name: "Saved Custom source" })
          .getAttribute("src"),
      ).toBe("https://private.example/new-workspace"),
    );
  });

  it("does not render a late success or stale rejection after unmount", async () => {
    const pendingSuccess = deferred<AccessResult>();
    const request = vi.fn().mockImplementation(() => pendingSuccess.promise);
    const view = render(
      <CustomSourcePreview
        api={apiWith(request)}
        input={input("image")}
        creativeId="creative-a"
        variantId="variant-a"
      />,
    );
    await waitFor(() => expect(request).toHaveBeenCalledTimes(1));
    view.unmount();
    pendingSuccess.resolve({ url: "https://private.example/after-unmount" });
    await Promise.resolve();
    expect(
      screen.queryByRole("img", { name: "Saved Custom source" }),
    ).toBeNull();

    const pendingError = deferred<AccessResult>();
    const secondRequest = vi
      .fn()
      .mockImplementation(() => pendingError.promise);
    const second = render(
      <CustomSourcePreview
        api={apiWith(secondRequest)}
        input={input("video")}
        creativeId="creative-b"
        variantId="variant-b"
      />,
    );
    await waitFor(() => expect(secondRequest).toHaveBeenCalledTimes(1));
    second.unmount();
    pendingError.reject(new Error("late denied"));
    await Promise.resolve();
    expect(screen.queryByRole("alert")).toBeNull();
  });
});
