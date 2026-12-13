// @vitest-environment jsdom
import {
  cleanup,
  fireEvent,
  render,
  screen,
  waitFor,
} from "@testing-library/react";
import type { ComponentProps, ReactNode } from "react";
import { afterEach, expect, it, vi } from "vitest";
import { StudioBuilder } from "./studio-builder";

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
vi.mock("next/navigation", () => ({
  useSearchParams: () => new URLSearchParams(),
}));
vi.mock("@/modules/creative/client/workspace-client", () => ({
  useWorkspace: () => ({
    status: "ready",
    id: "workspace",
    actorId: "actor",
    generation: 1,
  }),
  useWorkspaceApi: () => api,
  workspaceScopeKey: () => "checked-workspace",
  uploadCreativeMedia: vi.fn(),
}));
vi.mock("@/components/fastlane/app", () => ({ UploadArea: () => null }));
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
afterEach(cleanup);

it("saves Wall of Text as an image draft while its static renderer remains unavailable", async () => {
  request.mockReset();
  request.mockImplementation(async (path, init) => {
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
      language: "en",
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
