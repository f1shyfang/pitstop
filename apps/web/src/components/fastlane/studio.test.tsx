// @vitest-environment jsdom
import {
  cleanup,
  fireEvent,
  render,
  screen,
  waitFor,
} from "@testing-library/react";
import type { ComponentProps, ReactNode } from "react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { Studio } from "./studio";

const { request, workspace, workspaceApi } = vi.hoisted(() => {
  const request = vi.fn();
  const workspace = {
    id: "workspace-1",
    name: "Workspace",
    status: "ready",
  };
  return {
    request,
    workspace,
    workspaceApi: { request, isCurrent: () => true },
  };
});

vi.mock("@/modules/creative/client/workspace-client", () => ({
  useWorkspaceApi: () => workspaceApi,
  useWorkspace: () => workspace,
  workspaceScopeKey: (value: { id: string }) => value.id,
  uploadCreativeMedia: vi.fn(),
}));

vi.mock("@/modules/creative/presentation/studio-builder", () => ({
  StudioBuilder: () => null,
}));

vi.mock("./app", () => ({ UploadArea: () => null }));

vi.mock("next/image", () => ({
  default: () => null,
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
  Modal: ({ title, children }: { title: string; children: ReactNode }) => (
    <div role="dialog" aria-label={title}>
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
  version: 3,
  createdAt: "2026-10-29T00:00:00.000Z",
};

const initialScriptText = "First line\nSecond line";
const reloadedScriptText = "Updated revision after reload";

describe("Studio script revision editor", () => {
  afterEach(cleanup);

  beforeEach(() => {
    request.mockReset();
    let variantRead = 0;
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
        return Promise.resolve({ creative });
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
        return Promise.resolve({ script: { body: "saved" } });
      }
      throw new Error(`Unexpected Studio request: ${path}`);
    });
  });

  it("opens the stored text body, posts plain text, and reads the new revision", async () => {
    render(<Studio path="/studio/library" notify={vi.fn()} />);

    fireEvent.click(await screen.findByRole("button", { name: /Saved draft/ }));
    fireEvent.click(
      await screen.findByRole("button", { name: "New script revision" }),
    );

    const editor = screen.getByRole("textbox", {
      name: "New script revision",
    });
    expect(editor).toHaveProperty("value", initialScriptText);

    fireEvent.click(screen.getByRole("button", { name: "Save new revision" }));

    await waitFor(() => {
      expect(request).toHaveBeenCalledWith(
        expect.stringContaining("/creative/creatives/creative-1/scripts"),
        expect.objectContaining({
          method: "POST",
          body: JSON.stringify({
            expectedCreativeVersion: creative.version,
            body: initialScriptText,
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
