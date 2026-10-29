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
import { Studio, synchronizeStudioScriptDraft } from "./studio";

type TestWorkspace = {
  status: "ready";
  actor: { id: string };
  selectedWorkspace: { id: string; name: string };
  generation: number;
  current: () => TestWorkspace;
};

const { request, identityWorkspace } = vi.hoisted(() => {
  const state: {
    request: ReturnType<
      typeof vi.fn<(path: string, init?: RequestInit) => Promise<unknown>>
    >;
    snapshot: TestWorkspace;
  } = {
    request: vi.fn<(path: string, init?: RequestInit) => Promise<unknown>>(),
    snapshot: undefined as never,
  };
  state.snapshot = {
    status: "ready",
    actor: { id: "actor-1" },
    selectedWorkspace: { id: "workspace-1", name: "Workspace" },
    generation: 1,
    current: () => state.snapshot,
  };
  return { request: state.request, identityWorkspace: state };
});

vi.mock("@/components/providers/workspace-provider", () => ({
  useWorkspace: () => identityWorkspace.snapshot,
}));

vi.mock("@/lib/client/api-fetch", () => ({
  useWorkspaceApi: () => ({
    request: (path: string, init?: RequestInit) => request(path, init),
  }),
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
  version: 1,
  createdAt: "2026-10-29T00:00:00.000Z",
};

const initialScriptText = "First line\nSecond line";
const revisedScriptText = "Edited opening: First line\nSecond line";
const reloadedScriptText = "Updated revision after reload";

describe("Studio script revision editor", () => {
  afterEach(cleanup);

  beforeEach(() => {
    request.mockReset();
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
