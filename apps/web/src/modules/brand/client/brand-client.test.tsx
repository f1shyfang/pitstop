// @vitest-environment jsdom

import {
  act,
  cleanup,
  fireEvent,
  render,
  screen,
  waitFor,
} from "@testing-library/react";
import { StrictMode } from "react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { useWorkspaceApi } from "@/lib/client/api-fetch";
import { createEmptyProfile } from "../domain/model";
import { BrandProductsClient, BrandProfileClient } from "./brand-client";
import type { BrandMediaUploadPort } from "./media-upload-port";

const workspaceContext = vi.hoisted(() => ({ current: vi.fn() }));

vi.mock("@/components/providers/workspace-provider", () => ({
  useWorkspace: () => workspaceContext.current(),
}));

vi.mock("../../../components/fastlane/app", async () => {
  const React = await import("react");
  return {
    InfoRow: ({ children }: { children: React.ReactNode }) =>
      React.createElement("div", null, children),
  };
});

vi.mock("../../../components/fastlane/data", () => ({ brandFields: [] }));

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
    Icon: () => null,
    Modal: ({
      children,
      open,
      onClose,
    }: {
      children: React.ReactNode;
      open?: boolean;
      onClose?: () => void;
    }) =>
      open === undefined || open
        ? React.createElement(
            "div",
            null,
            React.createElement(
              "button",
              { type: "button", onClick: onClose },
              "Dismiss modal",
            ),
            children,
          )
        : null,
    Pills: () => null,
  };
});

type WorkspaceContext = {
  actor: { id: string } | null;
  generation: number;
  selectedWorkspace: { id: string } | null;
  status: "loading" | "ready" | "signed_out" | "error";
  current: () => WorkspaceContext;
  clear: ReturnType<typeof vi.fn>;
  refresh: ReturnType<typeof vi.fn>;
};

type PendingFetch = {
  path: string;
  method: string;
  body: BodyInit | null;
  headers: Headers;
  signal: AbortSignal | null;
  resolve(response: Response): void;
  reject(error: Error): void;
};

let activeWorkspace: WorkspaceContext;

function makeWorkspace(
  overrides: Partial<WorkspaceContext> = {},
): WorkspaceContext {
  return {
    actor: { id: "actor-a" },
    generation: 1,
    selectedWorkspace: { id: "workspace-a" },
    status: "ready",
    current: () => activeWorkspace,
    clear: vi.fn(),
    refresh: vi.fn(),
    ...overrides,
  };
}

function getButtonByName(name: string): HTMLButtonElement {
  const button = screen.getByRole("button", { name });
  if (!(button instanceof HTMLButtonElement))
    throw new Error(`Expected "${name}" to resolve to a button element.`);
  return button;
}

function getButtonsByName(name: string): HTMLButtonElement[] {
  return screen
    .getAllByRole("button", { name })
    .filter(
      (button): button is HTMLButtonElement =>
        button instanceof HTMLButtonElement,
    );
}

function jsonResponse(data: unknown, status = 200) {
  const body =
    status >= 400
      ? {
          error: {
            code: status === 401 ? "UNAUTHENTICATED" : "INTERNAL_ERROR",
            message:
              status === 500 ? "Current profile failed." : "Request failed.",
          },
        }
      : { data };
  return new Response(JSON.stringify(body), {
    status,
    headers: { "content-type": "application/json" },
  });
}

function jsonFailure(
  code: string,
  message: string,
  fields: Record<string, string>,
  status: number,
) {
  return new Response(
    JSON.stringify({
      error: { code, message, requestId: "request-1", fields },
    }),
    {
      status,
      headers: { "content-type": "application/json" },
    },
  );
}

function mockFetch() {
  const pending: PendingFetch[] = [];
  vi.stubGlobal(
    "fetch",
    vi.fn(
      (input: RequestInfo | URL, init?: RequestInit) =>
        new Promise<Response>((resolve, reject) => {
          pending.push({
            path: String(input),
            method: init?.method ?? "GET",
            body: init?.body ?? null,
            headers: new Headers(init?.headers),
            signal: init?.signal ?? null,
            resolve,
            reject,
          });
        }),
    ),
  );
  return pending;
}

function BrandHost({
  workspaceId = "workspace-a",
  generation = 1,
  mediaUploadPort,
}: {
  workspaceId?: string;
  generation?: number;
  mediaUploadPort?: BrandMediaUploadPort;
}) {
  const { request } = useWorkspaceApi();
  return (
    <BrandProductsClient
      workspace={{
        status: activeWorkspace.status,
        id: workspaceId,
        generation,
      }}
      request={request}
      notify={vi.fn()}
      mediaUploadPort={mediaUploadPort}
    />
  );
}

function BrandProfileHost() {
  const { request } = useWorkspaceApi();
  return (
    <BrandProfileClient
      workspace={{
        status: activeWorkspace.status,
        id: activeWorkspace.selectedWorkspace?.id ?? null,
        generation: activeWorkspace.generation,
      }}
      request={request}
      notify={vi.fn()}
    />
  );
}

function PronunciationHost({
  mediaUploadPort,
  notify = vi.fn(),
}: {
  mediaUploadPort?: BrandMediaUploadPort;
  notify?: (message: string) => void;
}) {
  const { request } = useWorkspaceApi();
  return (
    <BrandProfileClient
      workspace={{
        status: activeWorkspace.status,
        id: activeWorkspace.selectedWorkspace?.id ?? null,
        generation: activeWorkspace.generation,
      }}
      request={request}
      notify={notify}
      mediaUploadPort={mediaUploadPort}
    />
  );
}

function profileWithWebsite(workspaceId: string) {
  return {
    ...createEmptyProfile(workspaceId),
    website: {
      value: "https://example.test",
      provenance: { source: "user" as const, actorId: "actor-a" },
    },
  };
}

function pronunciationProfile(
  workspaceId: string,
  revision: number,
  audio: { assetId: string; version: string } | null = null,
) {
  return {
    ...createEmptyProfile(workspaceId),
    revision,
    pronunciation: {
      text: {
        value: "Māori pronunciation",
        provenance: { source: "user" as const, actorId: "actor-a" },
      },
      audio,
      confirmedAt: null,
    },
  };
}

function resolvePronunciationLoad(
  pending: PendingFetch[],
  attemptIndex: number,
  profile: ReturnType<typeof pronunciationProfile>,
  contextRevision: number,
  confirmed: boolean,
) {
  const profiles = pending.filter((entry) => entry.path.endsWith("/profile"));
  const contexts = pending.filter((entry) => entry.path.endsWith("/context"));
  profiles[attemptIndex]?.resolve(jsonResponse(profile));
  contexts[attemptIndex]?.resolve(
    jsonResponse({
      revision: contextRevision,
      timezone: "UTC",
      timezoneSource: "utc-fallback",
      promotion: null,
      pronunciation: { confirmed },
      media: [],
      mediaAvailable: true,
      mediaNextCursor: null,
    }),
  );
}

function profileWithProduct(workspaceId: string, revision = 4) {
  return {
    ...createEmptyProfile(workspaceId),
    revision,
    products: [
      {
        id: "a846c198-87c1-4ea6-b7a6-bf390bc99163",
        name: "Trail mug",
        description: "A sturdy travel mug.",
        priceDisplay: "$24",
        archivedAt: null,
        revision: 1,
        createdAt: "2026-10-01T00:00:00.000Z",
        updatedAt: "2026-10-01T00:00:00.000Z",
      },
    ],
  };
}

function resolveWorkspaceLoad(
  pending: PendingFetch[],
  workspaceId: string,
  attemptIndex: number,
  profileStatus = 200,
  profileData = createEmptyProfile(workspaceId),
) {
  const profileRequests = pending.filter((entry) =>
    entry.path.endsWith("/profile"),
  );
  const contextRequests = pending.filter((entry) =>
    entry.path.endsWith("/context"),
  );
  const profileRequest = profileRequests[attemptIndex];
  const contextRequest = contextRequests[attemptIndex];
  if (!profileRequest || !contextRequest)
    throw new Error(
      `Missing profile/context request pair at attempt ${attemptIndex}.`,
    );
  profileRequest.resolve(jsonResponse(profileData, profileStatus));
  contextRequest.resolve(
    jsonResponse({
      revision: profileData.revision,
      timezone: "UTC",
      timezoneSource: "utc-fallback",
      promotion: null,
      pronunciation: { confirmed: false },
      media: [],
      mediaAvailable: true,
      mediaNextCursor: null,
    }),
  );
}

beforeEach(() => {
  activeWorkspace = makeWorkspace();
  workspaceContext.current.mockImplementation(() => activeWorkspace);
});

afterEach(() => {
  cleanup();
  vi.useRealTimers();
  vi.unstubAllGlobals();
});

describe("Brand products profile load ownership", () => {
  it("keeps the successful Strict Mode replay load clear of the abandoned attempt's error", async () => {
    const pending = mockFetch();
    const view = render(
      <StrictMode>
        <BrandHost />
      </StrictMode>,
    );

    await waitFor(() => expect(pending).toHaveLength(4));
    const profiles = pending.filter((entry) => entry.path.endsWith("/profile"));
    expect(profiles).toHaveLength(2);
    expect(profiles[0].signal?.aborted).toBe(true);
    expect(profiles[1].signal?.aborted).toBe(false);

    await act(async () => resolveWorkspaceLoad(pending, "workspace-a", 1));
    await screen.findByRole("heading", { name: "Products" });
    expect(screen.queryByText("Loading your products…")).toBeNull();

    await act(async () => resolveWorkspaceLoad(pending, "workspace-a", 0, 500));
    await waitFor(() => expect(screen.queryByRole("alert")).toBeNull());
    expect(view.container.textContent).not.toContain("Current profile failed.");
  });

  it("keeps loading while an abandoned same-key attempt fails before the current one", async () => {
    const pending = mockFetch();
    render(
      <StrictMode>
        <BrandHost />
      </StrictMode>,
    );
    await waitFor(() => expect(pending).toHaveLength(4));

    await act(async () => resolveWorkspaceLoad(pending, "workspace-a", 0, 500));

    expect(screen.getByRole("status").textContent).toContain(
      "Loading your products",
    );
    expect(screen.queryByRole("alert")).toBeNull();
    await act(async () => resolveWorkspaceLoad(pending, "workspace-a", 1));
    await screen.findByRole("heading", { name: "Products" });
    expect(screen.queryByRole("alert")).toBeNull();
  });

  it("keeps a current profile failure visible with a retry action", async () => {
    const pending = mockFetch();
    render(<BrandHost />);
    await waitFor(() => expect(pending).toHaveLength(2));

    await act(async () => resolveWorkspaceLoad(pending, "workspace-a", 0, 500));

    expect((await screen.findAllByRole("alert")).at(-1)?.textContent).toContain(
      "Current profile failed.",
    );
    expect(screen.getByRole("button", { name: "Try again" })).toBeTruthy();
  });

  it("ignores an old workspace load that settles after the new workspace succeeds", async () => {
    const pending = mockFetch();
    const view = render(<BrandHost />);
    await waitFor(() => expect(pending).toHaveLength(2));
    const oldSignals = pending.map((entry) => entry.signal);

    activeWorkspace = makeWorkspace({
      actor: { id: "actor-b" },
      generation: 2,
      selectedWorkspace: { id: "workspace-b" },
    });
    view.rerender(<BrandHost workspaceId="workspace-b" generation={2} />);
    await waitFor(() => expect(pending).toHaveLength(4));
    expect(oldSignals.every((signal) => signal?.aborted)).toBe(true);

    await act(async () => resolveWorkspaceLoad(pending, "workspace-b", 1));
    await screen.findByRole("heading", { name: "Products" });
    await act(async () => resolveWorkspaceLoad(pending, "workspace-a", 0, 500));

    await waitFor(() => expect(screen.queryByRole("alert")).toBeNull());
    expect(screen.queryByText("Current profile failed.")).toBeNull();
    expect(activeWorkspace.clear).not.toHaveBeenCalled();
    expect(activeWorkspace.refresh).not.toHaveBeenCalled();
  });

  it("aborts the active Brand profile requests when the client unmounts", async () => {
    const pending = mockFetch();
    const view = render(<BrandHost />);
    await waitFor(() => expect(pending).toHaveLength(2));

    view.unmount();

    expect(pending.every((entry) => entry.signal?.aborted)).toBe(true);
  });

  it("uploads a selected demo through Creative and submits it with one product command", async () => {
    const pending = mockFetch();
    const uploadFiles = vi.fn(
      async ({ files, purpose }: { files: File[]; purpose: string }) =>
        files.map((file) => ({
          assetId:
            purpose === "product_demo"
              ? "8ae1fe6c-3b5e-41d4-a74e-8ca33d2f6618"
              : "e18710c8-cf35-4f8b-9a3a-b24797f537c0",
          version: "2",
          name: file.name,
          mimeType: file.type,
        })),
    );
    render(
      <BrandHost
        mediaUploadPort={{ uploadFiles } as unknown as BrandMediaUploadPort}
      />,
    );
    await waitFor(() => expect(pending).toHaveLength(2));
    await act(async () => resolveWorkspaceLoad(pending, "workspace-a", 0));
    await screen.findByRole("heading", { name: "Products" });

    await act(async () =>
      screen.getByRole("button", { name: "Add product" }).click(),
    );
    fireEvent.change(screen.getByLabelText("Product name"), {
      target: { value: "Trail mug" },
    });
    const photo = new File(["photo"], "mug.png", { type: "image/png" });
    fireEvent.change(screen.getByLabelText("Product photos"), {
      target: { files: [photo] },
    });
    const demo = new File(["video"], "mug-demo.mp4", { type: "video/mp4" });
    fireEvent.change(screen.getByLabelText("Product demo video (optional)"), {
      target: { files: [demo] },
    });
    const form = screen
      .getByRole("button", { name: "Save product" })
      .closest("form");
    if (!form) throw new Error("Product form was not rendered.");
    await act(async () => fireEvent.submit(form));

    await waitFor(() => expect(pending).toHaveLength(3));
    expect(uploadFiles).toHaveBeenNthCalledWith(
      1,
      expect.objectContaining({
        workspaceId: "workspace-a",
        generation: 1,
        purpose: "product_image",
        files: [photo],
        signal: expect.any(AbortSignal),
      }),
    );
    expect(uploadFiles).toHaveBeenNthCalledWith(
      2,
      expect.objectContaining({
        workspaceId: "workspace-a",
        generation: 1,
        purpose: "product_demo",
        files: [demo],
        signal: expect.any(AbortSignal),
      }),
    );
    expect(pending[2]?.method).toBe("POST");
    expect(pending[2]?.path).toContain("/api/brand/");
    expect(JSON.parse(String(pending[2]?.body))).toEqual({
      expectedRevision: 0,
      name: "Trail mug",
      description: "",
      priceDisplay: "",
      photos: [
        {
          assetId: "e18710c8-cf35-4f8b-9a3a-b24797f537c0",
          expectedAssetVersion: "2",
        },
      ],
      demo: {
        assetId: "8ae1fe6c-3b5e-41d4-a74e-8ca33d2f6618",
        expectedAssetVersion: "2",
      },
    });
    await act(async () =>
      pending[2]?.resolve(
        jsonResponse({
          profile: createEmptyProfile("workspace-a"),
          result: {},
          replayed: false,
        }),
      ),
    );
  });

  it("blocks a product selection with more than 20 photos and its demo", async () => {
    const pending = mockFetch();
    const uploadFiles = vi.fn(async () => []);
    render(
      <BrandHost
        mediaUploadPort={{ uploadFiles } as unknown as BrandMediaUploadPort}
      />,
    );
    await waitFor(() => expect(pending).toHaveLength(2));
    await act(async () => resolveWorkspaceLoad(pending, "workspace-a", 0));
    await screen.findByRole("heading", { name: "Products" });
    await act(async () =>
      screen.getByRole("button", { name: "Add product" }).click(),
    );
    fireEvent.change(screen.getByLabelText("Product name"), {
      target: { value: "Trail mug" },
    });
    const photos = Array.from(
      { length: 20 },
      (_, index) =>
        new File(["photo"], `photo-${index}.png`, { type: "image/png" }),
    );
    fireEvent.change(screen.getByLabelText("Product photos"), {
      target: { files: photos },
    });
    fireEvent.change(screen.getByLabelText("Product demo video (optional)"), {
      target: {
        files: [new File(["video"], "mug-demo.mp4", { type: "video/mp4" })],
      },
    });
    const form = screen
      .getByRole("button", { name: "Save product" })
      .closest("form");
    if (!form) throw new Error("Product form was not rendered.");
    await act(async () => fireEvent.submit(form));

    expect((await screen.findAllByRole("alert")).at(-1)?.textContent).toContain(
      "up to 20 selected files",
    );
    expect(uploadFiles).not.toHaveBeenCalled();
    expect(pending).toHaveLength(2);
  });

  it("retries a scoped saved demo read without reporting a partial summary as empty", async () => {
    const pending = mockFetch();
    const productProfile = profileWithProduct("workspace-a");
    const productId = productProfile.products[0].id;
    const uploadFiles = vi.fn();
    render(
      <BrandHost
        mediaUploadPort={{ uploadFiles } as unknown as BrandMediaUploadPort}
      />,
    );
    await waitFor(() => expect(pending).toHaveLength(2));
    await act(async () => {
      pending
        .find(({ path }) => path.endsWith("/profile"))
        ?.resolve(jsonResponse(productProfile));
      pending
        .find(({ path }) => path.endsWith("/context"))
        ?.resolve(
          jsonResponse({
            revision: productProfile.revision,
            timezone: "UTC",
            timezoneSource: "utc-fallback",
            promotion: null,
            media: [],
            mediaAvailable: true,
            mediaNextCursor: "more-associations",
          }),
        );
    });
    expect(screen.queryByText("No product demo on file.")).toBeNull();
    await act(async () => getButtonByName("Manage demo video").click());
    await waitFor(() => expect(pending).toHaveLength(3));
    expect(screen.getByText("Checking saved demo video…")).toBeTruthy();
    expect(
      screen.queryByText("No demo video is attached to this product."),
    ).toBeNull();
    await act(async () =>
      pending[2]?.resolve(
        jsonFailure(
          "PROVIDER_UNAVAILABLE",
          "Demo read temporarily unavailable.",
          {},
          503,
        ),
      ),
    );
    expect(screen.getByRole("alert").textContent).toContain(
      "Demo read temporarily unavailable.",
    );
    expect(
      screen.queryByText("No demo video is attached to this product."),
    ).toBeNull();
    await act(async () => getButtonByName("Retry saved demo read").click());
    await waitFor(() => expect(pending).toHaveLength(4));
    expect(pending[3]?.method).toBe("GET");
    expect(pending[3]?.path).toBe(pending[2]?.path);
    expect(pending[3]?.path).toContain(`usage=demo&productId=${productId}`);
    await act(async () =>
      pending[3]?.resolve(
        jsonResponse({
          items: [
            {
              usage: "demo",
              productId,
              availability: "ready",
              previewUrl: "/api/test-private-demo",
              assetId: "8ae1fe6c-3b5e-41d4-a74e-8ca33d2f6618",
            },
          ],
          nextCursor: null,
        }),
      ),
    );
    expect(
      screen.getByRole("link", { name: "View private demo preview" }),
    ).toHaveProperty("pathname", "/api/test-private-demo");
    expect(uploadFiles).not.toHaveBeenCalled();

    await act(async () => getButtonByName("Close").click());
    await act(async () => getButtonByName("Manage demo video").click());
    await waitFor(() => expect(pending).toHaveLength(5));
    await act(async () =>
      pending[4]?.resolve(jsonResponse({ items: [], nextCursor: null })),
    );
    expect(
      screen.getByText("No demo video is attached to this product."),
    ).toBeTruthy();
  });

  it("retries a failed demo upload and PUT without reselection or changing the command key", async () => {
    const pending = mockFetch();
    const productProfile = profileWithProduct("workspace-a");
    let uploadAttempts = 0;
    const uploadFiles = vi.fn(async ({ files }: { files: File[] }) => {
      uploadAttempts += 1;
      if (uploadAttempts === 1)
        throw new Error("Temporary upload interruption.");
      return files.map((file) => ({
        assetId: "8ae1fe6c-3b5e-41d4-a74e-8ca33d2f6618",
        version: "2",
        name: file.name,
        mimeType: file.type,
      }));
    });
    render(
      <BrandHost
        mediaUploadPort={{ uploadFiles } as unknown as BrandMediaUploadPort}
      />,
    );
    await waitFor(() => expect(pending).toHaveLength(2));
    await act(async () =>
      resolveWorkspaceLoad(pending, "workspace-a", 0, 200, productProfile),
    );
    await screen.findByRole("button", { name: "Manage demo video" });
    await act(async () =>
      screen.getByRole("button", { name: "Manage demo video" }).click(),
    );
    await waitFor(() => expect(pending).toHaveLength(3));
    await act(async () =>
      pending[2]?.resolve(jsonResponse({ items: [], nextCursor: null })),
    );
    const demo = new File(["video"], "mug-demo.mov", {
      type: "video/quicktime",
    });
    fireEvent.change(screen.getByLabelText("Choose demo video"), {
      target: { files: [demo] },
    });

    await act(async () =>
      screen.getByRole("button", { name: "Attach demo" }).click(),
    );
    expect((await screen.findAllByRole("alert")).at(-1)?.textContent).toContain(
      "Temporary upload interruption",
    );
    expect(
      screen.getByText(/mug-demo\.mov.*selected, not attached/u),
    ).toBeTruthy();
    await act(async () =>
      screen.getByRole("button", { name: "Retry upload or attach" }).click(),
    );
    await waitFor(() => expect(pending).toHaveLength(4));
    expect(uploadFiles).toHaveBeenCalledTimes(2);
    expect(JSON.parse(String(pending[3]?.body))).toEqual({
      expectedRevision: 4,
      assetId: "8ae1fe6c-3b5e-41d4-a74e-8ca33d2f6618",
      expectedAssetVersion: "2",
    });
    const firstKey = pending[3]?.headers.get("Idempotency-Key");

    await act(async () =>
      pending[3]?.resolve(
        jsonFailure("INTERNAL_ERROR", "Temporary attach failure.", {}, 500),
      ),
    );
    expect((await screen.findAllByRole("alert")).at(-1)?.textContent).toContain(
      "Temporary attach failure",
    );
    await act(async () =>
      screen.getByRole("button", { name: "Retry upload or attach" }).click(),
    );
    await waitFor(() => expect(pending).toHaveLength(5));
    expect(uploadFiles).toHaveBeenCalledTimes(2);
    expect(pending[4]?.headers.get("Idempotency-Key")).toBe(firstKey);
    expect(JSON.parse(String(pending[4]?.body))).toEqual(
      JSON.parse(String(pending[3]?.body)),
    );
    await act(async () =>
      pending[4]?.resolve(
        jsonResponse({
          profile: { ...productProfile, revision: 5 },
          result: {},
          replayed: false,
        }),
      ),
    );
  });

  it("rebases a retained product demo after conflict and retries against the new revision", async () => {
    const pending = mockFetch();
    const productProfile = profileWithProduct("workspace-a");
    const latestProfile = profileWithProduct("workspace-a", 5);
    const uploadFiles = vi.fn(async ({ files }: { files: File[] }) =>
      files.map((file) => ({
        assetId: "8ae1fe6c-3b5e-41d4-a74e-8ca33d2f6618",
        version: "2",
        name: file.name,
        mimeType: file.type,
      })),
    );
    render(
      <BrandHost
        mediaUploadPort={{ uploadFiles } as unknown as BrandMediaUploadPort}
      />,
    );
    await waitFor(() => expect(pending).toHaveLength(2));
    await act(async () =>
      resolveWorkspaceLoad(pending, "workspace-a", 0, 200, productProfile),
    );
    await screen.findByRole("button", { name: "Manage demo video" });
    await act(async () =>
      screen.getByRole("button", { name: "Manage demo video" }).click(),
    );
    await waitFor(() => expect(pending).toHaveLength(3));
    await act(async () =>
      pending[2]?.resolve(jsonResponse({ items: [], nextCursor: null })),
    );
    const demo = new File(["video"], "mug-demo.mp4", { type: "video/mp4" });
    fireEvent.change(screen.getByLabelText("Choose demo video"), {
      target: { files: [demo] },
    });
    await act(async () =>
      screen.getByRole("button", { name: "Attach demo" }).click(),
    );
    await waitFor(() => expect(pending).toHaveLength(4));
    const firstKey = pending[3]?.headers.get("Idempotency-Key");
    await act(async () =>
      pending[3]?.resolve(
        jsonFailure("CONFLICT", "Revision conflict.", {}, 409),
      ),
    );
    await screen.findAllByRole("button", { name: "Reload current version" });
    const reloadButtons = screen.getAllByRole("button", {
      name: "Reload current version",
    });
    await act(async () => reloadButtons.at(-1)?.click());
    await waitFor(() => expect(pending).toHaveLength(6));
    await act(async () =>
      resolveWorkspaceLoad(pending, "workspace-a", 1, 200, latestProfile),
    );
    await waitFor(() => expect(pending).toHaveLength(7));
    await act(async () => pending[6]?.resolve(jsonResponse(latestProfile)));
    await waitFor(() =>
      expect(getButtonByName("Attach demo").disabled).toBe(false),
    );
    await act(async () =>
      screen.getByRole("button", { name: "Attach demo" }).click(),
    );
    await waitFor(() => expect(pending).toHaveLength(8));
    expect(uploadFiles).toHaveBeenCalledTimes(1);
    expect(JSON.parse(String(pending[7]?.body))).toEqual({
      expectedRevision: 5,
      assetId: "8ae1fe6c-3b5e-41d4-a74e-8ca33d2f6618",
      expectedAssetVersion: "2",
    });
    expect(pending[7]?.headers.get("Idempotency-Key")).not.toBe(firstKey);
  });

  it("ignores a late demo upload completion after switching workspaces", async () => {
    const pending = mockFetch();
    let resolveUpload:
      | ((
          value: {
            assetId: string;
            version: string;
            name: string;
            mimeType: string;
          }[],
        ) => void)
      | null = null;
    const uploadFiles = vi.fn(
      ({ signal }: { signal: AbortSignal }) =>
        new Promise<
          { assetId: string; version: string; name: string; mimeType: string }[]
        >((resolve) => {
          resolveUpload = resolve;
          void signal;
        }),
    );
    const view = render(
      <BrandHost
        mediaUploadPort={{ uploadFiles } as unknown as BrandMediaUploadPort}
      />,
    );
    await waitFor(() => expect(pending).toHaveLength(2));
    await act(async () =>
      resolveWorkspaceLoad(
        pending,
        "workspace-a",
        0,
        200,
        profileWithProduct("workspace-a"),
      ),
    );
    await act(async () =>
      screen.getByRole("button", { name: "Manage demo video" }).click(),
    );
    await waitFor(() => expect(pending).toHaveLength(3));
    await act(async () =>
      pending[2]?.resolve(jsonResponse({ items: [], nextCursor: null })),
    );
    fireEvent.change(screen.getByLabelText("Choose demo video"), {
      target: {
        files: [new File(["video"], "mug-demo.mp4", { type: "video/mp4" })],
      },
    });
    await act(async () =>
      screen.getByRole("button", { name: "Attach demo" }).click(),
    );
    expect(uploadFiles).toHaveBeenCalledTimes(1);

    activeWorkspace = makeWorkspace({
      actor: { id: "actor-b" },
      generation: 2,
      selectedWorkspace: { id: "workspace-b" },
    });
    view.rerender(
      <BrandHost
        workspaceId="workspace-b"
        generation={2}
        mediaUploadPort={{ uploadFiles } as unknown as BrandMediaUploadPort}
      />,
    );
    expect(uploadFiles.mock.calls[0]?.[0].signal.aborted).toBe(true);
    await waitFor(() => expect(pending).toHaveLength(5));
    await act(async () => resolveWorkspaceLoad(pending, "workspace-b", 1));
    await screen.findByRole("heading", { name: "Products" });

    await act(async () =>
      resolveUpload?.([
        {
          assetId: "8ae1fe6c-3b5e-41d4-a74e-8ca33d2f6618",
          version: "2",
          name: "mug-demo.mp4",
          mimeType: "video/mp4",
        },
      ]),
    );
    expect(
      pending.some(
        (request) =>
          request.path.includes("/products/") && request.method === "PUT",
      ),
    ).toBe(false);
  });

  it("fences a late demo PUT rejection after closing and reopening another product", async () => {
    const pending = mockFetch();
    const singleProduct = profileWithProduct("workspace-a");
    const firstProduct = singleProduct.products[0];
    if (!firstProduct) throw new Error("Product fixture is missing.");
    const profile = {
      ...singleProduct,
      products: [
        firstProduct,
        {
          ...firstProduct,
          id: "24b83aca-5ec1-4c50-8cae-12a488ba6c9c",
          name: "Camp lantern",
        },
      ],
    };
    const uploadFiles = vi.fn(async ({ files }: { files: File[] }) =>
      files.map((file) => ({
        assetId: "8ae1fe6c-3b5e-41d4-a74e-8ca33d2f6618",
        version: "2",
        name: file.name,
        mimeType: file.type,
      })),
    );
    render(
      <BrandHost
        mediaUploadPort={{ uploadFiles } as unknown as BrandMediaUploadPort}
      />,
    );
    await waitFor(() => expect(pending).toHaveLength(2));
    await act(async () =>
      resolveWorkspaceLoad(pending, "workspace-a", 0, 200, profile),
    );
    const demoButtons = await screen.findAllByRole("button", {
      name: "Manage demo video",
    });
    await act(async () => demoButtons[0]?.click());
    await waitFor(() => expect(pending).toHaveLength(3));
    await act(async () =>
      pending[2]?.resolve(jsonResponse({ items: [], nextCursor: null })),
    );
    fireEvent.change(screen.getByLabelText("Choose demo video"), {
      target: {
        files: [new File(["video"], "mug-demo.mp4", { type: "video/mp4" })],
      },
    });
    await act(async () =>
      screen.getByRole("button", { name: "Attach demo" }).click(),
    );
    await waitFor(() => expect(pending).toHaveLength(4));

    await act(async () =>
      screen.getByRole("button", { name: "Dismiss modal" }).click(),
    );
    await act(async () =>
      pending[3]?.resolve(
        jsonFailure("INTERNAL_ERROR", "Old product attach failed.", {}, 500),
      ),
    );
    await waitFor(() => expect(screen.queryByRole("alert")).toBeNull());
    await waitFor(() =>
      expect(
        getButtonsByName("Manage demo video").every(
          (button) => !button.disabled,
        ),
      ).toBe(true),
    );
    await act(async () =>
      screen.getAllByRole("button", { name: "Manage demo video" })[1]?.click(),
    );
    await waitFor(() => expect(pending).toHaveLength(5));
    await act(async () =>
      pending[4]?.resolve(jsonResponse({ items: [], nextCursor: null })),
    );
    fireEvent.change(screen.getByLabelText("Choose demo video"), {
      target: {
        files: [new File(["video"], "lantern-demo.mp4", { type: "video/mp4" })],
      },
    });

    expect(screen.queryByRole("alert")).toBeNull();
    expect(getButtonByName("Attach demo").disabled).toBe(false);
    expect(
      screen.getByText(/lantern-demo\.mp4.*selected, not attached/u),
    ).toBeTruthy();
  });
});

describe("Brand website refresh admission UX", () => {
  it("opens the authorized active job from conflict without issuing another POST", async () => {
    const pending = mockFetch();
    render(<BrandProfileHost />);
    await waitFor(() => expect(pending).toHaveLength(2));
    pending[0].resolve(jsonResponse(profileWithWebsite("workspace-a")));
    pending[1].resolve(
      jsonResponse({
        revision: 0,
        timezone: "UTC",
        timezoneSource: "utc-fallback",
        promotion: null,
        pronunciation: { confirmed: false },
        media: [],
        mediaAvailable: true,
        mediaNextCursor: null,
      }),
    );

    await screen.findByRole("button", { name: "Refresh brand profile" });
    await act(async () =>
      screen.getByRole("button", { name: "Refresh brand profile" }).click(),
    );
    await waitFor(() => expect(pending).toHaveLength(3));
    pending[2].resolve(
      jsonFailure(
        "CONFLICT",
        "A refresh is already active.",
        { existingJobId: "f7fc6d72-093d-4c7d-9bef-1304c9dd0ac3" },
        409,
      ),
    );

    const openButton = await screen.findByRole("button", {
      name: "Open existing refresh",
    });
    expect(pending.filter((entry) => entry.method === "POST")).toHaveLength(1);
    await act(async () => openButton.click());
    await waitFor(() => expect(pending).toHaveLength(4));
    expect(pending[3].path).toContain(
      "/refresh/f7fc6d72-093d-4c7d-9bef-1304c9dd0ac3",
    );
    expect(pending[3].method).toBe("GET");
    const job = {
      id: "f7fc6d72-093d-4c7d-9bef-1304c9dd0ac3",
      status: "succeeded",
      jobRevision: 1,
      baseKnowledgeRevision: 0,
      suggestions: [],
      errorCode: null,
    };
    pending[3].resolve(jsonResponse(job));
    await waitFor(() => expect(pending).toHaveLength(5));
    pending[4].resolve(jsonResponse(job));
    await screen.findByText("Review the sourced suggestions below.");
    expect(pending.filter((entry) => entry.method === "POST")).toHaveLength(1);
  });

  it("uses retryAfterSeconds to disable refresh until the workspace delay expires", async () => {
    const pending = mockFetch();
    render(<BrandProfileHost />);
    await waitFor(() => expect(pending).toHaveLength(2));
    pending[0].resolve(jsonResponse(profileWithWebsite("workspace-a")));
    pending[1].resolve(
      jsonResponse({
        revision: 0,
        timezone: "UTC",
        timezoneSource: "utc-fallback",
        promotion: null,
        pronunciation: { confirmed: false },
        media: [],
        mediaAvailable: true,
        mediaNextCursor: null,
      }),
    );

    await screen.findByRole("button", { name: "Refresh brand profile" });
    vi.useFakeTimers();
    await act(async () =>
      screen.getByRole("button", { name: "Refresh brand profile" }).click(),
    );
    expect(pending).toHaveLength(3);
    await act(async () =>
      pending[2].resolve(
        jsonFailure(
          "RATE_LIMITED",
          "Refresh is temporarily limited.",
          { retryAfterSeconds: "2" },
          429,
        ),
      ),
    );

    const button = getButtonByName("Refresh available in 2s");
    expect(button.disabled).toBe(true);
    await act(async () => {
      await vi.advanceTimersByTimeAsync(1_000);
    });
    expect(getButtonByName("Refresh available in 1s").disabled).toBe(true);
    await act(async () => {
      await vi.advanceTimersByTimeAsync(1_000);
    });
    expect(getButtonByName("Refresh brand profile").disabled).toBe(false);
    expect(pending.filter((entry) => entry.method === "POST")).toHaveLength(1);
    await act(async () =>
      screen.getByRole("button", { name: "Refresh brand profile" }).click(),
    );
    expect(pending).toHaveLength(4);
    const firstKey = new Headers(
      (fetch as unknown as ReturnType<typeof vi.fn>).mock.calls[2]?.[1]
        ?.headers,
    ).get("Idempotency-Key");
    const retriedKey = new Headers(
      (fetch as unknown as ReturnType<typeof vi.fn>).mock.calls[3]?.[1]
        ?.headers,
    ).get("Idempotency-Key");
    expect(retriedKey).toBe(firstKey);
    await act(async () =>
      pending[3].resolve(
        jsonFailure("PROVIDER_UNAVAILABLE", "Refresh is unavailable.", {}, 503),
      ),
    );
  });
});

describe("Brand pronunciation audio mutation responses", () => {
  it("retains the exact selected File for a failed upload retry", async () => {
    const pending = mockFetch();
    const upload = vi
      .fn<BrandMediaUploadPort["uploadFiles"]>()
      .mockRejectedValueOnce(Error("Upload interrupted"))
      .mockResolvedValue([
        {
          assetId: "00000000-0000-4000-8000-000000000303",
          version: "creative-v1",
          name: "retained.wav",
          mimeType: "audio/wav",
        },
      ]);
    render(<PronunciationHost mediaUploadPort={{ uploadFiles: upload }} />);
    await waitFor(() => expect(pending).toHaveLength(2));
    await act(async () =>
      resolvePronunciationLoad(
        pending,
        0,
        pronunciationProfile("workspace-a", 5),
        5,
        false,
      ),
    );
    const file = new File(["wav"], "retained.wav", { type: "audio/wav" });
    fireEvent.change(screen.getByLabelText("Choose audio recording"), {
      target: { files: [file] },
    });
    fireEvent.click(
      await screen.findByRole("button", { name: "Retry recording upload" }),
    );
    await waitFor(() => expect(pending).toHaveLength(3));
    expect(upload).toHaveBeenCalledTimes(2);
    expect(upload.mock.calls[0]?.[0].files[0]).toBe(file);
    expect(upload.mock.calls[1]?.[0].files[0]).toBe(file);
  });

  it("does not rebind a retained recording to changed pronunciation text and drops it on workspace change", async () => {
    const pending = mockFetch();
    const port: BrandMediaUploadPort = {
      uploadFiles: vi.fn(async () => [
        {
          assetId: "00000000-0000-4000-8000-000000000303",
          version: "creative-v1",
          name: "retained.wav",
          mimeType: "audio/wav",
        },
      ]),
    };
    const view = render(<PronunciationHost mediaUploadPort={port} />);
    await waitFor(() => expect(pending).toHaveLength(2));
    await act(async () =>
      resolvePronunciationLoad(
        pending,
        0,
        pronunciationProfile("workspace-a", 5),
        5,
        false,
      ),
    );
    fireEvent.change(screen.getByLabelText("Choose audio recording"), {
      target: {
        files: [new File(["wav"], "retained.wav", { type: "audio/wav" })],
      },
    });
    await waitFor(() => expect(pending).toHaveLength(3));
    await act(async () =>
      pending[2]?.resolve(
        jsonFailure("PROVIDER_UNAVAILABLE", "Recording response lost", {}, 503),
      ),
    );
    await screen.findByRole("button", { name: "Retry recording attachment" });
    fireEvent.click(screen.getByRole("button", { name: "Edit" }));
    fireEvent.change(screen.getByLabelText("Pronunciation"), {
      target: { value: "Changed pronunciation" },
    });
    fireEvent.click(screen.getByRole("button", { name: "Save" }));
    await waitFor(() => expect(pending).toHaveLength(4));
    const original = pronunciationProfile("workspace-a", 6);
    const changed = {
      ...original,
      pronunciation: {
        ...original.pronunciation,
        text: {
          ...original.pronunciation.text,
          value: "Changed pronunciation",
        },
      },
    };
    await act(async () =>
      pending[3]?.resolve(
        jsonResponse({ profile: changed, result: {}, replayed: false }),
      ),
    );
    expect(
      await screen.findByText(
        "Pronunciation text changed. Choose a recording for the current text.",
      ),
    ).toBeTruthy();
    expect(
      screen.getByRole("button", { name: "Retry recording attachment" }),
    ).toHaveProperty("disabled", true);
    activeWorkspace = makeWorkspace({
      actor: { id: "actor-b" },
      selectedWorkspace: { id: "workspace-b" },
      generation: 2,
    });
    view.rerender(<PronunciationHost mediaUploadPort={port} />);
    expect(
      screen.queryByRole("button", { name: "Retry recording attachment" }),
    ).toBeNull();
    expect(port.uploadFiles).toHaveBeenCalledTimes(1);
  });

  it("retries the same verified recording attachment without uploading again after a lost response", async () => {
    const pending = mockFetch();
    const notify = vi.fn();
    const asset = {
      assetId: "00000000-0000-4000-8000-000000000303",
      version: "creative-v1",
      name: "retained.wav",
      mimeType: "audio/wav",
    };
    const port: BrandMediaUploadPort = {
      uploadFiles: vi.fn(async () => [asset]),
    };
    render(<PronunciationHost mediaUploadPort={port} notify={notify} />);
    await waitFor(() => expect(pending).toHaveLength(2));
    await act(async () =>
      resolvePronunciationLoad(
        pending,
        0,
        pronunciationProfile("workspace-a", 5),
        5,
        false,
      ),
    );
    fireEvent.change(screen.getByLabelText("Choose audio recording"), {
      target: {
        files: [new File(["wav"], "retained.wav", { type: "audio/wav" })],
      },
    });
    await waitFor(() => expect(pending).toHaveLength(3));
    await act(async () =>
      pending[2]?.resolve(
        jsonFailure("PROVIDER_UNAVAILABLE", "Recording response lost", {}, 503),
      ),
    );
    await screen.findAllByText("Recording response lost");
    fireEvent.click(
      screen.getByRole("button", { name: "Retry recording attachment" }),
    );
    await waitFor(() => expect(pending).toHaveLength(4));
    expect(port.uploadFiles).toHaveBeenCalledTimes(1);
    expect(pending[3]?.body).toBe(pending[2]?.body);
    expect(pending[3]?.headers.get("Idempotency-Key")).toBe(
      pending[2]?.headers.get("Idempotency-Key"),
    );
    await act(async () =>
      pending[3]?.resolve(
        jsonResponse({
          profile: pronunciationProfile("workspace-a", 6, {
            assetId: asset.assetId,
            version: asset.version,
          }),
          result: { assetId: asset.assetId },
          revision: 6,
          committedRevision: 6,
          replayed: true,
        }),
      ),
    );
    await waitFor(() =>
      expect(notify).toHaveBeenCalledWith("Pronunciation recording attached."),
    );
    expect(
      screen.queryByRole("button", { name: "Retry recording attachment" }),
    ).toBeNull();
  });

  it("preserves the exact recording command after a conflicting edit and authoritative reload", async () => {
    const pending = mockFetch();
    const asset = {
      assetId: "00000000-0000-4000-8000-000000000303",
      version: "creative-v1",
      name: "retained.wav",
      mimeType: "audio/wav",
    };
    const port: BrandMediaUploadPort = {
      uploadFiles: vi.fn(async () => [asset]),
    };
    render(<PronunciationHost mediaUploadPort={port} />);
    await waitFor(() => expect(pending).toHaveLength(2));
    await act(async () =>
      resolvePronunciationLoad(
        pending,
        0,
        pronunciationProfile("workspace-a", 5),
        5,
        false,
      ),
    );
    fireEvent.change(screen.getByLabelText("Choose audio recording"), {
      target: {
        files: [new File(["wav"], "retained.wav", { type: "audio/wav" })],
      },
    });
    await waitFor(() => expect(pending).toHaveLength(3));
    await act(async () =>
      pending[2]?.resolve(
        jsonFailure("PROVIDER_UNAVAILABLE", "Recording response lost", {}, 503),
      ),
    );
    await screen.findByRole("button", { name: "Retry recording attachment" });
    fireEvent.click(screen.getByRole("button", { name: "Edit" }));
    fireEvent.change(screen.getByLabelText("Pronunciation"), {
      target: { value: "Changed pronunciation" },
    });
    fireEvent.click(screen.getByRole("button", { name: "Save" }));
    await waitFor(() => expect(pending).toHaveLength(4));
    await act(async () =>
      pending[3]?.resolve(jsonFailure("CONFLICT", "Brand changed", {}, 409)),
    );
    const reload = (
      await screen.findAllByRole("button", { name: "Reload current version" })
    ).at(0);
    if (!reload) throw new Error("Reload control missing");
    fireEvent.click(reload);
    await waitFor(() => expect(pending).toHaveLength(6));
    await act(async () =>
      resolvePronunciationLoad(
        pending,
        1,
        pronunciationProfile("workspace-a", 7, {
          assetId: "00000000-0000-4000-8000-000000000304",
          version: "creative-v2",
        }),
        7,
        false,
      ),
    );
    fireEvent.click(screen.getByRole("button", { name: "Dismiss modal" }));
    fireEvent.click(
      screen.getByRole("button", { name: "Retry recording attachment" }),
    );
    await waitFor(() => expect(pending).toHaveLength(7));
    expect(pending[6]?.body).toBe(pending[2]?.body);
    expect(pending[6]?.headers.get("Idempotency-Key")).toBe(
      pending[2]?.headers.get("Idempotency-Key"),
    );
    expect(port.uploadFiles).toHaveBeenCalledTimes(1);
  });

  it.each(["replaced", "removed", "version", "text"])(
    "reports current pronunciation after a historic recording replay with %s content",
    async (change) => {
      const pending = mockFetch();
      const notify = vi.fn();
      const asset = {
        assetId: "00000000-0000-4000-8000-000000000303",
        version: "creative-v1",
        name: "retained.wav",
        mimeType: "audio/wav",
      };
      const port: BrandMediaUploadPort = {
        uploadFiles: vi.fn(async () => [asset]),
      };
      render(<PronunciationHost mediaUploadPort={port} notify={notify} />);
      await waitFor(() => expect(pending).toHaveLength(2));
      await act(async () =>
        resolvePronunciationLoad(
          pending,
          0,
          pronunciationProfile("workspace-a", 5),
          5,
          false,
        ),
      );
      fireEvent.change(screen.getByLabelText("Choose audio recording"), {
        target: {
          files: [new File(["wav"], "retained.wav", { type: "audio/wav" })],
        },
      });
      await waitFor(() => expect(pending).toHaveLength(3));
      await act(async () =>
        pending[2]?.resolve(
          jsonFailure(
            "PROVIDER_UNAVAILABLE",
            "Recording response lost",
            {},
            503,
          ),
        ),
      );
      fireEvent.click(
        await screen.findByRole("button", {
          name: "Retry recording attachment",
        }),
      );
      await waitFor(() => expect(pending).toHaveLength(4));
      const current = pronunciationProfile(
        "workspace-a",
        7,
        change === "removed"
          ? null
          : {
              assetId:
                change === "replaced"
                  ? "00000000-0000-4000-8000-000000000304"
                  : asset.assetId,
              version: change === "version" ? "creative-v2" : asset.version,
            },
      );
      if (change === "text")
        current.pronunciation.text.value = "New pronunciation";
      await act(async () =>
        pending[3]?.resolve(
          jsonResponse({
            profile: current,
            result: { assetId: asset.assetId },
            revision: 6,
            committedRevision: 6,
            replayed: true,
          }),
        ),
      );
      expect(notify).not.toHaveBeenCalledWith(
        "Pronunciation recording attached.",
      );
      expect(
        await screen.findByText(
          "Recording retry resolved. Review the current pronunciation before choosing a recording.",
        ),
      ).toBeTruthy();
      expect(
        screen.queryByRole("button", { name: "Retry recording attachment" }),
      ).toBeNull();
      expect(port.uploadFiles).toHaveBeenCalledTimes(1);
    },
  );

  it("preserves a newer successful command when an older recording replay completes", async () => {
    const pending = mockFetch();
    const notify = vi.fn();
    const asset = {
      assetId: "00000000-0000-4000-8000-000000000303",
      version: "creative-v1",
      name: "retained.wav",
      mimeType: "audio/wav",
    };
    render(
      <PronunciationHost
        mediaUploadPort={{ uploadFiles: vi.fn(async () => [asset]) }}
        notify={notify}
      />,
    );
    await waitFor(() => expect(pending).toHaveLength(2));
    await act(async () =>
      resolvePronunciationLoad(
        pending,
        0,
        pronunciationProfile("workspace-a", 5),
        5,
        false,
      ),
    );
    fireEvent.change(screen.getByLabelText("Choose audio recording"), {
      target: {
        files: [new File(["wav"], "retained.wav", { type: "audio/wav" })],
      },
    });
    await waitFor(() => expect(pending).toHaveLength(3));
    await act(async () =>
      pending[2]?.resolve(
        jsonFailure("PROVIDER_UNAVAILABLE", "Recording response lost", {}, 503),
      ),
    );
    await screen.findByRole("button", { name: "Retry recording attachment" });
    fireEvent.click(screen.getByRole("button", { name: "Edit" }));
    fireEvent.click(screen.getByRole("button", { name: "Save" }));
    await waitFor(() => expect(pending).toHaveLength(4));
    const current = pronunciationProfile("workspace-a", 7, {
      assetId: "00000000-0000-4000-8000-000000000304",
      version: "creative-v2",
    });
    await act(async () =>
      pending[3]?.resolve(
        jsonResponse({ profile: current, result: {}, replayed: false }),
      ),
    );
    fireEvent.click(
      screen.getByRole("button", { name: "Retry recording attachment" }),
    );
    await waitFor(() => expect(pending).toHaveLength(5));
    expect(pending[4]?.body).toBe(pending[2]?.body);
    expect(pending[4]?.headers.get("Idempotency-Key")).toBe(
      pending[2]?.headers.get("Idempotency-Key"),
    );
    await act(async () =>
      pending[4]?.resolve(
        jsonResponse({
          profile: pronunciationProfile("workspace-a", 6, {
            assetId: asset.assetId,
            version: asset.version,
          }),
          result: { assetId: asset.assetId },
          committedRevision: 6,
          replayed: true,
        }),
      ),
    );
    expect(notify).not.toHaveBeenCalledWith(
      "Pronunciation recording attached.",
    );
    expect(
      await screen.findByText(
        "Recording retry resolved. Review the current pronunciation before choosing a recording.",
      ),
    ).toBeTruthy();
    expect(
      screen.queryByRole("button", { name: "Retry recording attachment" }),
    ).toBeNull();
    fireEvent.click(screen.getByRole("button", { name: "Edit" }));
    fireEvent.click(screen.getByRole("button", { name: "Save" }));
    await waitFor(() =>
      expect(pending.filter((entry) => entry.method === "PUT")).toHaveLength(4),
    );
    const commands = pending.filter((entry) => entry.method === "PUT");
    const body = commands[3]?.body;
    if (typeof body !== "string") throw new Error("Expected a JSON command");
    expect(JSON.parse(body)).toHaveProperty("expectedRevision", 7);
  });

  it("accepts attach and clear profiles, then reloads confirmation context for the committed revision", async () => {
    const pending = mockFetch();
    const notify = vi.fn();
    const mediaUploadPort: BrandMediaUploadPort = {
      uploadFiles: vi.fn(async () => [
        {
          assetId: "00000000-0000-4000-8000-000000000303",
          version: "creative-v1",
          name: "pronunciation.wav",
          mimeType: "audio/wav",
        },
      ]),
    };
    render(
      <PronunciationHost mediaUploadPort={mediaUploadPort} notify={notify} />,
    );
    await waitFor(() => expect(pending).toHaveLength(2));
    await act(async () => {
      resolvePronunciationLoad(
        pending,
        0,
        pronunciationProfile("workspace-a", 5),
        5,
        false,
      );
    });

    fireEvent.change(screen.getByLabelText("Choose audio recording"), {
      target: {
        files: [new File(["wav"], "pronunciation.wav", { type: "audio/wav" })],
      },
    });
    await waitFor(() => expect(pending).toHaveLength(3));
    expect(pending[2]?.method).toBe("PUT");
    await act(async () =>
      pending[2]?.resolve(
        jsonResponse({
          profile: pronunciationProfile("workspace-a", 6, {
            assetId: "00000000-0000-4000-8000-000000000303",
            version: "creative-v1",
          }),
          result: { assetId: "00000000-0000-4000-8000-000000000303" },
          revision: 6,
          committedRevision: 6,
          replayed: false,
        }),
      ),
    );
    await waitFor(() => expect(pending).toHaveLength(5));
    await act(async () =>
      resolvePronunciationLoad(
        pending,
        1,
        pronunciationProfile("workspace-a", 6, {
          assetId: "00000000-0000-4000-8000-000000000303",
          version: "creative-v1",
        }),
        6,
        false,
      ),
    );
    expect(
      await screen.findByText(
        "A pronunciation recording is attached to this text.",
      ),
    ).toBeTruthy();
    expect(notify).toHaveBeenCalledWith("Pronunciation recording attached.");

    await act(async () =>
      screen.getByRole("button", { name: "Remove recording" }).click(),
    );
    await waitFor(() => expect(pending).toHaveLength(6));
    expect(pending[5]?.method).toBe("PUT");
    await act(async () =>
      pending[5]?.resolve(
        jsonResponse({
          profile: pronunciationProfile("workspace-a", 7),
          result: null,
          revision: 7,
          committedRevision: 7,
          replayed: false,
        }),
      ),
    );
    await waitFor(() => expect(pending).toHaveLength(8));
    await act(async () =>
      resolvePronunciationLoad(
        pending,
        2,
        pronunciationProfile("workspace-a", 7),
        7,
        false,
      ),
    );
    await waitFor(() =>
      expect(notify).toHaveBeenCalledWith("Pronunciation recording removed."),
    );

    await act(async () =>
      screen.getByRole("button", { name: "Yes, that’s right" }).click(),
    );
    await waitFor(() => expect(pending).toHaveLength(9));
    expect(pending[8]?.method).toBe("POST");
    await act(async () =>
      pending[8]?.resolve(
        jsonResponse({
          profile: pronunciationProfile("workspace-a", 8),
          result: null,
          committedRevision: 8,
          replayed: false,
        }),
      ),
    );
    await waitFor(() => expect(pending).toHaveLength(11));
    expect(pending[9]?.path).toContain("/profile");
    expect(pending[10]?.path).toContain("/context");
    await act(async () =>
      resolvePronunciationLoad(
        pending,
        3,
        pronunciationProfile("workspace-a", 8),
        8,
        true,
      ),
    );
    await waitFor(() =>
      expect(notify).toHaveBeenCalledWith("Pronunciation confirmed."),
    );
    expect(
      screen.getByText("Confirmed for the currently available text and audio."),
    ).toBeTruthy();
    expect(getButtonByName("Yes, that’s right").disabled).toBe(true);
  });

  it("does not display confirmation when refreshed context belongs to an older profile revision", async () => {
    const pending = mockFetch();
    render(<PronunciationHost />);
    await waitFor(() => expect(pending).toHaveLength(2));
    await act(async () =>
      resolvePronunciationLoad(
        pending,
        0,
        pronunciationProfile("workspace-a", 5),
        5,
        false,
      ),
    );

    await act(async () =>
      screen.getByRole("button", { name: "Yes, that’s right" }).click(),
    );
    await waitFor(() => expect(pending).toHaveLength(3));
    await act(async () =>
      pending[2]?.resolve(
        jsonResponse({
          profile: pronunciationProfile("workspace-a", 6),
          result: null,
          committedRevision: 6,
          replayed: false,
        }),
      ),
    );
    await waitFor(() => expect(pending).toHaveLength(5));
    await act(async () =>
      resolvePronunciationLoad(
        pending,
        1,
        pronunciationProfile("workspace-a", 6),
        5,
        true,
      ),
    );

    expect(
      screen.queryByText(
        "Confirmed for the currently available text and audio.",
      ),
    ).toBeNull();
    expect(getButtonByName("Yes, that’s right").disabled).toBe(false);
  });
});

describe("recording attachment definitive conflict recovery", () => {
  it("requires reviewed reload and consent before a fresh revision/key attempt without reuploading", async () => {
    const pending = mockFetch(),
      notify = vi.fn();
    const asset = {
      assetId: "00000000-0000-4000-8000-000000000303",
      version: "creative-v1",
      name: "retained.wav",
      mimeType: "audio/wav",
    };
    const port: BrandMediaUploadPort = {
      uploadFiles: vi.fn(async () => [asset]),
    };
    render(<PronunciationHost mediaUploadPort={port} notify={notify} />);
    await waitFor(() => expect(pending).toHaveLength(2));
    await act(async () =>
      resolvePronunciationLoad(
        pending,
        0,
        pronunciationProfile("workspace-a", 5),
        5,
        false,
      ),
    );
    fireEvent.change(screen.getByLabelText("Choose audio recording"), {
      target: {
        files: [new File(["wav"], "retained.wav", { type: "audio/wav" })],
      },
    });
    await waitFor(() => expect(pending).toHaveLength(3));
    await act(async () =>
      pending[2].resolve(jsonFailure("CONFLICT", "Brand changed", {}, 409)),
    );
    fireEvent.click(
      (
        await screen.findAllByRole("button", { name: "Reload current version" })
      )[0],
    );
    await waitFor(() => expect(pending).toHaveLength(5));
    await act(async () =>
      resolvePronunciationLoad(
        pending,
        1,
        pronunciationProfile("workspace-a", 6, {
          assetId: "00000000-0000-4000-8000-000000000304",
          version: "other-v1",
        }),
        6,
        false,
      ),
    );
    const attach = await screen.findByRole("button", {
      name: "Attach retained recording to reviewed version",
    });
    expect(attach).toHaveProperty("disabled", true);
    expect(pending.filter((entry) => entry.method === "PUT")).toHaveLength(1);
    fireEvent.click(
      screen.getByLabelText(
        "Replace the recording on this reviewed Brand version",
      ),
    );
    fireEvent.click(attach);
    await waitFor(() => expect(pending).toHaveLength(6));
    expect(JSON.parse(String(pending[5].body))).toEqual({
      expectedRevision: 6,
      text: "Māori pronunciation",
      audio: { assetId: asset.assetId, expectedAssetVersion: asset.version },
    });
    expect(pending[5].headers.get("Idempotency-Key")).not.toBe(
      pending[2].headers.get("Idempotency-Key"),
    );
    expect(port.uploadFiles).toHaveBeenCalledTimes(1);
    expect(notify).not.toHaveBeenCalled();
    await act(async () =>
      pending[5].resolve(
        jsonFailure(
          "PROVIDER_UNAVAILABLE",
          "Fresh attachment response lost",
          {},
          503,
        ),
      ),
    );
    fireEvent.click(
      await screen.findByRole("button", { name: "Retry recording attachment" }),
    );
    await waitFor(() => expect(pending).toHaveLength(7));
    expect(pending[6].body).toBe(pending[5].body);
    expect(pending[6].headers.get("Idempotency-Key")).toBe(
      pending[5].headers.get("Idempotency-Key"),
    );
    expect(port.uploadFiles).toHaveBeenCalledTimes(1);
    await act(async () =>
      pending[6].resolve(
        jsonResponse({
          profile: pronunciationProfile("workspace-a", 7, {
            assetId: asset.assetId,
            version: asset.version,
          }),
          result: {},
          replayed: false,
        }),
      ),
    );
    await waitFor(() =>
      expect(notify).toHaveBeenCalledWith("Pronunciation recording attached."),
    );
  });
});

describe("recording conflict recovery scope and permission fences", () => {
  const asset = {
    assetId: "00000000-0000-4000-8000-000000000303",
    version: "creative-v1",
    name: "retained.wav",
    mimeType: "audio/wav",
  };
  async function rejectedAttachment() {
    const pending = mockFetch(),
      notify = vi.fn();
    const port: BrandMediaUploadPort = {
      uploadFiles: vi.fn(async () => [asset]),
    };
    const view = render(
      <PronunciationHost mediaUploadPort={port} notify={notify} />,
    );
    await waitFor(() => expect(pending).toHaveLength(2));
    await act(async () =>
      resolvePronunciationLoad(
        pending,
        0,
        pronunciationProfile("workspace-a", 5),
        5,
        false,
      ),
    );
    fireEvent.change(screen.getByLabelText("Choose audio recording"), {
      target: {
        files: [new File(["wav"], "retained.wav", { type: "audio/wav" })],
      },
    });
    await waitFor(() => expect(pending).toHaveLength(3));
    await act(async () =>
      pending[2].resolve(jsonFailure("CONFLICT", "Brand changed", {}, 409)),
    );
    return { pending, notify, port, view };
  }
  it.each(["workspace", "actor", "generation"])(
    "does not restore attachment recovery after a late reload across %s replacement",
    async (scope) => {
      const { pending, notify, port, view } = await rejectedAttachment();
      fireEvent.click(
        screen.getByRole("button", {
          name: "Reload recording attachment version",
        }),
      );
      await waitFor(() => expect(pending).toHaveLength(5));
      activeWorkspace = makeWorkspace({
        generation: 2,
        ...(scope === "workspace"
          ? { selectedWorkspace: { id: "workspace-b" } }
          : scope === "actor"
            ? { actor: { id: "actor-b" } }
            : {}),
      });
      view.rerender(
        <PronunciationHost mediaUploadPort={port} notify={notify} />,
      );
      await act(async () =>
        resolvePronunciationLoad(
          pending,
          1,
          pronunciationProfile("workspace-a", 6),
          6,
          false,
        ),
      );
      expect(
        screen.queryByRole("button", {
          name: "Attach retained recording to reviewed version",
        }),
      ).toBeNull();
      expect(pending.filter((entry) => entry.method === "PUT")).toHaveLength(1);
      expect(port.uploadFiles).toHaveBeenCalledTimes(1);
      expect(notify).not.toHaveBeenCalled();
    },
  );
  it("does not allow a fresh attachment after permission-denied reload", async () => {
    const { pending, notify, port } = await rejectedAttachment();
    fireEvent.click(
      screen.getByRole("button", {
        name: "Reload recording attachment version",
      }),
    );
    await waitFor(() => expect(pending).toHaveLength(5));
    await act(async () => {
      pending[3].resolve(
        jsonFailure("FORBIDDEN", "Workspace access denied", {}, 403),
      );
      pending[4].resolve(
        jsonFailure("FORBIDDEN", "Workspace access denied", {}, 403),
      );
    });
    await screen.findByText("Workspace access denied");
    expect(
      screen.getByRole("button", {
        name: "Attach retained recording to reviewed version",
      }),
    ).toHaveProperty("disabled", true);
    expect(
      screen.getByLabelText(
        "Replace the recording on this reviewed Brand version",
      ),
    ).toHaveProperty("disabled", true);
    expect(pending.filter((entry) => entry.method === "PUT")).toHaveLength(1);
    expect(port.uploadFiles).toHaveBeenCalledTimes(1);
    expect(notify).not.toHaveBeenCalled();
  });
  it("revokes prior recording consent when the next version read is denied", async () => {
    const { pending, notify, port } = await rejectedAttachment();
    fireEvent.click(
      screen.getByRole("button", {
        name: "Reload recording attachment version",
      }),
    );
    await waitFor(() => expect(pending).toHaveLength(5));
    await act(async () =>
      resolvePronunciationLoad(
        pending,
        1,
        pronunciationProfile("workspace-a", 6),
        6,
        false,
      ),
    );
    fireEvent.click(
      screen.getByLabelText(
        "Replace the recording on this reviewed Brand version",
      ),
    );
    fireEvent.click(
      screen.getByRole("button", {
        name: "Reload recording attachment version",
      }),
    );
    await waitFor(() => expect(pending).toHaveLength(7));
    await act(async () => {
      for (const entry of pending.slice(5))
        entry.resolve(
          jsonFailure("FORBIDDEN", "Workspace access denied", {}, 403),
        );
    });
    await screen.findByText("Workspace access denied");
    expect(screen.queryByText(/Reviewed Brand revision 6/)).toBeNull();
    const box = screen.getByLabelText(
      "Replace the recording on this reviewed Brand version",
    );
    expect(box).toHaveProperty("checked", false);
    expect(box).toHaveProperty("disabled", true);
    const attach = screen.getByRole("button", {
      name: "Attach retained recording to reviewed version",
    });
    expect(attach).toHaveProperty("disabled", true);
    fireEvent.click(attach);
    expect(pending.filter((entry) => entry.method === "PUT")).toHaveLength(1);
    expect(port.uploadFiles).toHaveBeenCalledTimes(1);
    expect(notify).not.toHaveBeenCalled();
  });
  it("retires the attachment retry when role loss rejects the reviewed write", async () => {
    const { pending, notify, port } = await rejectedAttachment();
    fireEvent.click(
      screen.getByRole("button", {
        name: "Reload recording attachment version",
      }),
    );
    await waitFor(() => expect(pending).toHaveLength(5));
    await act(async () =>
      resolvePronunciationLoad(
        pending,
        1,
        pronunciationProfile("workspace-a", 6),
        6,
        false,
      ),
    );
    fireEvent.click(
      screen.getByLabelText(
        "Replace the recording on this reviewed Brand version",
      ),
    );
    fireEvent.click(
      screen.getByRole("button", {
        name: "Attach retained recording to reviewed version",
      }),
    );
    await waitFor(() => expect(pending).toHaveLength(6));
    await act(async () =>
      pending[5].resolve(
        jsonFailure("FORBIDDEN", "Brand write access revoked", {}, 403),
      ),
    );
    await screen.findByText(
      /Workspace permission no longer permits this attachment/,
    );
    expect(
      screen.queryByRole("button", { name: "Retry recording attachment" }),
    ).toBeNull();
    expect(
      screen.queryByRole("button", {
        name: "Attach retained recording to reviewed version",
      }),
    ).toBeNull();
    expect(port.uploadFiles).toHaveBeenCalledTimes(1);
    expect(notify).not.toHaveBeenCalled();
  });
});
it("surfaces a failed current context read and offers a read-only retry for product photos", async () => {
  const pending = mockFetch();
  render(<BrandHost />);
  await waitFor(() => expect(pending).toHaveLength(2));
  pending[0].resolve(jsonResponse(profileWithProduct("workspace-a", 4)));
  pending[1].resolve(jsonResponse({}, 500));
  await screen.findByRole("heading", { name: "Products" });
  expect(getButtonByName("Manage photos").disabled).toBe(true);
  expect(
    screen.getByRole("button", { name: /Retry.*context|Reload.*context/i }),
  ).toBeTruthy();
});
it("offers current website job readback after a definite stale-result apply conflict", async () => {
  const pending = mockFetch();
  render(<BrandProfileHost />);
  await waitFor(() => expect(pending).toHaveLength(2));
  pending[0].resolve(jsonResponse(profileWithWebsite("workspace-a")));
  pending[1].resolve(
    jsonResponse({
      revision: 0,
      timezone: "UTC",
      timezoneSource: "utc-fallback",
      promotion: null,
      pronunciation: { confirmed: false },
      media: [],
      mediaAvailable: true,
      mediaNextCursor: null,
    }),
  );
  fireEvent.click(
    await screen.findByRole("button", { name: "Refresh brand profile" }),
  );
  await waitFor(() => expect(pending).toHaveLength(3));
  const id = "f7fc6d72-093d-4c7d-9bef-1304c9dd0ac3";
  pending[2].resolve(
    jsonResponse({ jobId: id, replayed: false, status: "queued" }),
  );
  await waitFor(() => expect(pending).toHaveLength(4));
  pending[3].resolve(
    jsonResponse({
      id,
      status: "succeeded",
      jobRevision: 2,
      baseKnowledgeRevision: 0,
      suggestions: [
        {
          id: "fd07c2b3-f02f-45d5-b513-feb5c94d7981",
          field: "name",
          value: "Suggested name",
          sourceUrl: "https://example.test",
          retrievedAt: "2026-12-01T00:00:00.000Z",
        },
      ],
      errorCode: null,
    }),
  );
  fireEvent.click(await screen.findByRole("checkbox"));
  fireEvent.click(screen.getByRole("button", { name: "Apply selected" }));
  await waitFor(() => expect(pending).toHaveLength(5));
  pending[4].resolve(
    jsonFailure(
      "CONFLICT",
      "Refresh result changed. Reload it before applying.",
      {},
      409,
    ),
  );
  await screen.findByText(
    "The refresh result or Brand profile changed. Reload the current refresh result before selecting suggestions again.",
  );
  expect(
    screen.getByRole("button", {
      name: /Reload.*refresh|Refresh.*result|Check status/i,
    }),
  ).toBeTruthy();
});

function currentContext(revision = 0, mediaAvailable = true) {
  return {
    revision,
    timezone: "UTC",
    timezoneSource: "utc-fallback",
    promotion: null,
    pronunciation: { confirmed: false },
    media: [],
    mediaAvailable,
    mediaNextCursor: null,
  };
}
const refreshId = "f7fc6d72-093d-4c7d-9bef-1304c9dd0ac3";
function completedRefresh(overrides: Record<string, unknown> = {}) {
  return {
    id: refreshId,
    status: "succeeded",
    jobRevision: 2,
    baseKnowledgeRevision: 0,
    suggestions: [
      {
        id: "fd07c2b3-f02f-45d5-b513-feb5c94d7981",
        field: "name",
        value: "Suggested name",
        sourceUrl: "https://example.test",
        retrievedAt: "2026-12-01T00:00:00.000Z",
      },
    ],
    errorCode: null,
    ...overrides,
  };
}
async function openCompletedRefresh() {
  const pending = mockFetch();
  const view = render(<BrandProfileHost />);
  await waitFor(() => expect(pending).toHaveLength(2));
  await act(async () => {
    pending[0].resolve(jsonResponse(profileWithWebsite("workspace-a")));
    pending[1].resolve(jsonResponse(currentContext()));
  });
  fireEvent.click(
    screen.getByRole("button", { name: "Refresh brand profile" }),
  );
  await waitFor(() => expect(pending).toHaveLength(3));
  pending[2].resolve(
    jsonResponse({ jobId: refreshId, replayed: false, status: "queued" }),
  );
  await waitFor(() => expect(pending).toHaveLength(4));
  pending[3].resolve(jsonResponse(completedRefresh()));
  await screen.findByRole("checkbox");
  return { pending, view };
}
async function resolveRefreshRead(
  pending: PendingFetch[],
  from: number,
  profileRevision = 0,
) {
  await waitFor(() => expect(pending).toHaveLength(from + 2));
  await act(async () => {
    pending[from].resolve(
      jsonResponse({
        ...profileWithWebsite("workspace-a"),
        revision: profileRevision,
      }),
    );
    pending[from + 1].resolve(jsonResponse(currentContext(profileRevision)));
  });
  await waitFor(() => expect(pending).toHaveLength(from + 3));
  return pending[from + 2];
}
it("recovers context independently with one GET and unlocks photos without a write", async () => {
  const pending = mockFetch();
  render(<BrandHost />);
  await waitFor(() => expect(pending).toHaveLength(2));
  pending[0].resolve(jsonResponse(profileWithProduct("workspace-a", 4)));
  pending[1].resolve(jsonResponse({}, 500));
  fireEvent.click(
    await screen.findByRole("button", { name: "Retry Brand context" }),
  );
  await waitFor(() => expect(pending).toHaveLength(3));
  expect(pending[2].method).toBe("GET");
  expect(pending[2].path).toContain("/context");
  pending[2].resolve(jsonResponse(currentContext(4)));
  await waitFor(() =>
    expect(getButtonByName("Manage photos").disabled).toBe(false),
  );
  expect(pending.every((item) => item.method === "GET")).toBe(true);
});
it("renders the profile while an independent context read is held and serializes context refresh clicks", async () => {
  const pending = mockFetch();
  render(<BrandHost />);
  await waitFor(() => expect(pending).toHaveLength(2));
  pending[0].resolve(jsonResponse(profileWithProduct("workspace-a", 4)));
  await screen.findByRole("heading", { name: "Products" });
  expect(getButtonByName("Refresh Brand context").disabled).toBe(true);
  pending[1].resolve(jsonResponse(currentContext(4)));
  await waitFor(() =>
    expect(getButtonByName("Refresh Brand context").disabled).toBe(false),
  );
  act(() => {
    getButtonByName("Refresh Brand context").click();
    getButtonByName("Refresh Brand context").click();
  });
  await waitFor(() => expect(pending).toHaveLength(3));
  pending[2].resolve(jsonResponse(currentContext(4, false)));
  await waitFor(() =>
    expect(getButtonByName("Manage photos").disabled).toBe(true),
  );
  expect(screen.queryByText(/could not be loaded/)).toBeNull();
});
it("does not adopt a mismatched context and permits explicit coherent profile reload", async () => {
  const pending = mockFetch();
  render(<BrandHost />);
  await waitFor(() => expect(pending).toHaveLength(2));
  pending[0].resolve(jsonResponse(profileWithProduct("workspace-a", 4)));
  pending[1].resolve(jsonResponse(currentContext(5)));
  fireEvent.click(
    await screen.findByRole("button", { name: "Reload current Brand profile" }),
  );
  await waitFor(() => expect(pending).toHaveLength(4));
  expect(getButtonByName("Manage photos").disabled).toBe(true);
  pending[2].resolve(jsonResponse(profileWithProduct("workspace-a", 5)));
  pending[3].resolve(jsonResponse(currentContext(5)));
  await waitFor(() =>
    expect(getButtonByName("Manage photos").disabled).toBe(false),
  );
});
it("preserves website editor text while retrying context", async () => {
  const pending = mockFetch();
  render(<BrandProfileHost />);
  await waitFor(() => expect(pending).toHaveLength(2));
  pending[0].resolve(jsonResponse(profileWithWebsite("workspace-a")));
  pending[1].resolve(jsonResponse({}, 500));
  fireEvent.click(await screen.findByRole("button", { name: "Edit website" }));
  fireEvent.change(screen.getByLabelText("Website"), {
    target: { value: "https://my-unsaved.test" },
  });
  fireEvent.click(screen.getByRole("button", { name: "Retry Brand context" }));
  await waitFor(() => expect(pending).toHaveLength(3));
  pending[2].resolve(jsonResponse(currentContext()));
  await waitFor(() =>
    expect(screen.queryByText(/context could not/)).toBeNull(),
  );
  expect((screen.getByLabelText("Website") as HTMLTextAreaElement).value).toBe(
    "https://my-unsaved.test",
  );
});
it.each(["actor", "workspace", "generation"])(
  "ignores context retry after %s switch",
  async (change) => {
    const pending = mockFetch();
    const view = render(<BrandProfileHost />);
    await waitFor(() => expect(pending).toHaveLength(2));
    pending[0].resolve(jsonResponse(profileWithWebsite("workspace-a")));
    pending[1].resolve(jsonResponse({}, 500));
    fireEvent.click(
      await screen.findByRole("button", { name: "Retry Brand context" }),
    );
    await waitFor(() => expect(pending).toHaveLength(3));
    activeWorkspace = makeWorkspace({
      actor: { id: change === "actor" ? "actor-b" : "actor-a" },
      selectedWorkspace: {
        id: change === "workspace" ? "workspace-b" : "workspace-a",
      },
      generation: 2,
    });
    view.rerender(<BrandProfileHost key="new-scope" />);
    await waitFor(() => expect(pending).toHaveLength(5));
    pending[3].resolve(
      jsonResponse(
        profileWithWebsite(
          activeWorkspace.selectedWorkspace?.id ?? "workspace-a",
        ),
      ),
    );
    pending[4].resolve(jsonResponse(currentContext()));
    await act(async () =>
      pending[2].resolve(
        jsonResponse({ ...currentContext(), timezone: "Private/Old" }),
      ),
    );
    expect(screen.queryByText(/Private\/Old/)).toBeNull();
  },
);
it("reads a job completed elsewhere without another admission or apply", async () => {
  const { pending } = await openCompletedRefresh();
  fireEvent.click(screen.getByRole("checkbox"));
  fireEvent.click(screen.getByRole("button", { name: "Apply selected" }));
  await waitFor(() => expect(pending).toHaveLength(5));
  pending[4].resolve(
    jsonFailure(
      "CONFLICT",
      "Refresh result changed. Reload it before applying.",
      {},
      409,
    ),
  );
  fireEvent.click(
    await screen.findByRole("button", {
      name: "Reload current refresh result",
    }),
  );
  const read = await resolveRefreshRead(pending, 5, 1);
  read.resolve(
    jsonResponse(completedRefresh({ status: "applied", jobRevision: 3 })),
  );
  await screen.findByText("Selected suggestions were applied.");
  expect(screen.queryByRole("checkbox")).toBeNull();
  expect(pending.slice(5).every((item) => item.method === "GET")).toBe(true);
  expect(
    pending.filter(
      (item) => item.path.endsWith("/refresh") && item.method === "POST",
    ),
  ).toHaveLength(1);
});
it("keeps old choices blocked after failed job readback and requires fresh selection after recovery", async () => {
  const { pending } = await openCompletedRefresh();
  fireEvent.click(screen.getByRole("checkbox"));
  fireEvent.click(
    screen.getByRole("button", { name: "Reload current refresh result" }),
  );
  const failed = await resolveRefreshRead(pending, 4);
  failed.reject(Error("private read failure"));
  await screen.findByText(
    "Current refresh result could not be loaded. Retry readback before choosing suggestions.",
  );
  expect((screen.getByRole("checkbox") as HTMLInputElement).disabled).toBe(
    true,
  );
  expect(screen.queryByText(/private read/)).toBeNull();
  fireEvent.click(
    screen.getByRole("button", { name: "Reload current refresh result" }),
  );
  const read = await resolveRefreshRead(pending, 7);
  read.resolve(jsonResponse(completedRefresh({ jobRevision: 3 })));
  await waitFor(() =>
    expect((screen.getByRole("checkbox") as HTMLInputElement).disabled).toBe(
      false,
    ),
  );
  expect((screen.getByRole("checkbox") as HTMLInputElement).checked).toBe(
    false,
  );
  expect(getButtonByName("Apply selected").disabled).toBe(true);
});
it("does not rebase old website suggestions onto a newer profile", async () => {
  const { pending } = await openCompletedRefresh();
  fireEvent.click(screen.getByRole("checkbox"));
  fireEvent.click(
    screen.getByRole("button", { name: "Reload current refresh result" }),
  );
  const read = await resolveRefreshRead(pending, 4, 1);
  read.resolve(jsonResponse(completedRefresh()));
  await screen.findByText(/Brand knowledge or the saved website changed since/);
  expect((screen.getByRole("checkbox") as HTMLInputElement).disabled).toBe(
    true,
  );
  expect(getButtonByName("Apply selected").disabled).toBe(true);
  expect(pending.slice(4).every((item) => item.method === "GET")).toBe(true);
});
it("keeps an uncertain apply's exact command through readback and retries without a fresh key", async () => {
  const { pending } = await openCompletedRefresh();
  fireEvent.click(screen.getByRole("checkbox"));
  fireEvent.click(screen.getByRole("button", { name: "Apply selected" }));
  await waitFor(() => expect(pending).toHaveLength(5));
  pending[4].reject(Error("lost apply reply"));
  await screen.findByRole("button", { name: "Retry exact apply" });
  expect((screen.getByRole("checkbox") as HTMLInputElement).disabled).toBe(
    true,
  );
  fireEvent.click(
    screen.getByRole("button", { name: "Reload current refresh result" }),
  );
  const read = await resolveRefreshRead(pending, 5, 1);
  read.resolve(jsonResponse(completedRefresh()));
  await waitFor(() =>
    expect(getButtonByName("Retry exact apply").disabled).toBe(false),
  );
  fireEvent.click(screen.getByRole("button", { name: "Retry exact apply" }));
  await waitFor(() => expect(pending).toHaveLength(9));
  expect(pending[8].body).toBe(pending[4].body);
  expect(pending[8].headers.get("Idempotency-Key")).toBe(
    pending[4].headers.get("Idempotency-Key"),
  );
  pending[8].resolve(
    jsonResponse({
      profile: { ...profileWithWebsite("workspace-a"), revision: 1 },
      replayed: true,
    }),
  );
  await screen.findByText("Selected suggestions were applied.");
  expect(
    pending.filter(
      (item) => item.path.endsWith("/refresh") && item.method === "POST",
    ),
  ).toHaveLength(1);
});
it("serializes held apply against repeated apply and status readback", async () => {
  const { pending } = await openCompletedRefresh();
  fireEvent.click(screen.getByRole("checkbox"));
  const apply = screen.getByRole("button", { name: "Apply selected" });
  act(() => {
    fireEvent.click(apply);
    fireEvent.click(apply);
  });
  await waitFor(() => expect(pending).toHaveLength(5));
  expect(getButtonByName("Reload current refresh result").disabled).toBe(true);
  expect((screen.getByRole("checkbox") as HTMLInputElement).disabled).toBe(
    true,
  );
  pending[4].resolve(
    jsonResponse({
      profile: { ...profileWithWebsite("workspace-a"), revision: 1 },
    }),
  );
  await screen.findByText("Selected suggestions were applied.");
});

it("keeps result choices blocked when the profile readback fails without requesting another job", async () => {
  const { pending } = await openCompletedRefresh();
  fireEvent.click(screen.getByRole("checkbox"));
  fireEvent.click(
    screen.getByRole("button", { name: "Reload current refresh result" }),
  );
  await waitFor(() => expect(pending).toHaveLength(6));
  pending[4].resolve(jsonResponse({}, 500));
  pending[5].resolve(jsonResponse(currentContext()));
  await screen.findByText(
    "Current refresh result could not be loaded. Retry readback before choosing suggestions.",
  );
  expect(pending).toHaveLength(6);
  expect(getButtonByName("Apply selected").disabled).toBe(true);
  expect((screen.getByRole("checkbox") as HTMLInputElement).disabled).toBe(
    true,
  );
});
it("does not wait for unrelated held context when reading current website job status", async () => {
  const { pending } = await openCompletedRefresh();
  fireEvent.click(
    screen.getByRole("button", { name: "Reload current refresh result" }),
  );
  await waitFor(() => expect(pending).toHaveLength(6));
  pending[4].resolve(jsonResponse(profileWithWebsite("workspace-a")));
  await waitFor(() => expect(pending).toHaveLength(7));
  pending[6].resolve(
    jsonResponse(completedRefresh({ status: "dismissed", jobRevision: 3 })),
  );
  await screen.findByText("Refresh result dismissed.");
  expect(screen.queryByRole("checkbox")).toBeNull();
  pending[5].resolve(jsonResponse(currentContext()));
});
it.each(["actor", "workspace", "generation"])(
  "does not attach late job readback after %s changes",
  async (change) => {
    const { pending, view } = await openCompletedRefresh();
    fireEvent.click(
      screen.getByRole("button", { name: "Reload current refresh result" }),
    );
    const read = await resolveRefreshRead(pending, 4);
    activeWorkspace = makeWorkspace({
      actor: { id: change === "actor" ? "actor-b" : "actor-a" },
      selectedWorkspace: {
        id: change === "workspace" ? "workspace-b" : "workspace-a",
      },
      generation: 2,
    });
    view.rerender(<BrandProfileHost key="switched-job-scope" />);
    await waitFor(() => expect(pending).toHaveLength(9));
    pending[7].resolve(
      jsonResponse(
        profileWithWebsite(
          activeWorkspace.selectedWorkspace?.id ?? "workspace-a",
        ),
      ),
    );
    pending[8].resolve(jsonResponse(currentContext()));
    await screen.findByRole("button", { name: "Refresh brand profile" });
    await act(async () =>
      read.resolve(
        jsonResponse(completedRefresh({ status: "applied", jobRevision: 3 })),
      ),
    );
    expect(screen.queryByText("Selected suggestions were applied.")).toBeNull();
    expect(screen.queryByRole("checkbox")).toBeNull();
  },
);
it("keeps the uncertain selection locked after failed readback and does not print transport errors", async () => {
  const { pending } = await openCompletedRefresh();
  fireEvent.click(screen.getByRole("checkbox"));
  fireEvent.click(screen.getByRole("button", { name: "Apply selected" }));
  await waitFor(() => expect(pending).toHaveLength(5));
  pending[4].reject(Error("private transport token"));
  await screen.findByRole("button", { name: "Retry exact apply" });
  expect(screen.queryByText(/private transport/)).toBeNull();
  fireEvent.click(
    screen.getByRole("button", { name: "Reload current refresh result" }),
  );
  const read = await resolveRefreshRead(pending, 5);
  read.reject(Error("private status error"));
  await screen.findByText(
    "Current refresh result could not be loaded. Retry readback before choosing suggestions.",
  );
  expect(getButtonByName("Retry exact apply").disabled).toBe(false);
  expect((screen.getByRole("checkbox") as HTMLInputElement).disabled).toBe(
    true,
  );
  expect(getButtonByName("Refresh brand profile").disabled).toBe(true);
  expect(
    pending.filter(
      (item) => item.path.endsWith("/refresh") && item.method === "POST",
    ),
  ).toHaveLength(1);
});
