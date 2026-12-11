// @vitest-environment jsdom
import {
  act,
  cleanup,
  fireEvent,
  render,
  screen,
  waitFor,
  within,
} from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { OutboundStudio } from "./outbound-studio";

const { request, push, replace, router, scope, api } = vi.hoisted(() => {
  const push = vi.fn();
  const replace = vi.fn();
  return {
    request:
      vi.fn<
        (
          path: string,
          init?: RequestInit,
          options?: { refreshOnNotFound?: boolean },
        ) => Promise<unknown>
      >(),
    push,
    replace,
    router: { push, replace },
    scope: {
      value: 1,
      query: "",
      current: true,
      actorId: "actor-1",
      workspaceId: "workspace-1",
    },
    api: {} as {
      request: (
        path: string,
        init?: RequestInit,
        options?: { refreshOnNotFound?: boolean },
      ) => Promise<unknown>;
      isCurrent: () => boolean;
    },
  };
});
api.request = (path, init, options) => request(path, init, options);
api.isCurrent = () => scope.current;

vi.mock("next/navigation", () => ({
  useRouter: () => router,
  useSearchParams: () => new URLSearchParams(scope.query),
}));
vi.mock("@/modules/creative/client/workspace-client", () => ({
  useWorkspace: () => ({
    status: "ready",
    actorId: scope.actorId,
    id: scope.workspaceId,
    name: "Workspace",
    generation: scope.value,
  }),
  useWorkspaceApi: () => api,
}));
vi.mock("@/components/fastlane/ui", () => ({
  Button: ({
    children,
    disabled,
    onClick,
  }: {
    children: React.ReactNode;
    disabled?: boolean;
    onClick?: () => void;
  }) => (
    <button type="button" disabled={disabled} onClick={onClick}>
      {children}
    </button>
  ),
  PageHeader: ({
    title,
    children,
  }: {
    title: string;
    children?: React.ReactNode;
  }) => (
    <header>
      <h1>{title}</h1>
      {children}
    </header>
  ),
}));

const revision = {
  id: "revision-1",
  candidateId: "candidate-1",
  draftId: "draft-1",
  slot: "initial" as const,
  text: "Hello Jordan",
};
const context = {
  id: "context-1",
  workspaceId: "workspace-1",
  prospectId: "prospect-1",
  briefRevisionId: "brief-rev-1",
  prospectRevisionId: "prospect-rev-1",
  briefSnapshot: {
    sender: "Alex",
    offer: "A product",
    audience: "Leads",
    cta: "May I share?",
    tone: "Warm",
    language: "en" as const,
    facts: [],
  },
  prospectSnapshot: {
    name: "Jordan",
    role: "Engineer",
    company: "Example",
    facts: [],
  },
  requiredFactIds: [],
  fieldBindings: {},
  reviewVersion: 1,
  reviewerVersion: "validator-v1",
  status: "clear" as const,
  confirmedReviewVersion: 1,
  facts: [],
  conflicts: [],
};
const draft = {
  id: "draft-1",
  workspaceId: "workspace-1",
  prospectId: "prospect-1",
  mode: "existing_connection" as const,
  version: 1,
  contextId: "context-1",
  contextEpoch: 1,
  selected: { initial: revision },
  acceptances: {},
};
const history = {
  items: [
    {
      kind: "text_revision",
      id: revision.id,
      createdAt: "2026-10-30T00:00:00.000Z",
      value: { ...revision, provenance: "edited" },
    },
  ],
  nextCursor: null,
};
const draftLoad = {
  draft,
  context,
  eligibility: {
    initial: { eligible: false, reasons: ["Review the selected revision."] },
  },
};
const followUpRevision = {
  ...revision,
  id: "revision-follow-up",
  slot: "follow_up_1" as const,
  text: "Following up tomorrow",
};
const sequenceDraftLoad = {
  ...draftLoad,
  draft: {
    ...draft,
    mode: "existing_connection" as const,
    selected: { initial: revision, follow_up_1: followUpRevision },
  },
  eligibility: {
    initial: { eligible: false, reasons: ["Review the selected revision."] },
    follow_up_1: {
      eligible: false,
      reasons: ["Review the selected revision."],
    },
  },
};

beforeEach(() => {
  request.mockReset();
  push.mockReset();
  replace.mockReset();
  scope.value = 1;
  scope.query = "";
  scope.current = true;
  scope.actorId = "actor-1";
  scope.workspaceId = "workspace-1";
  request.mockImplementation(async (path) => {
    if (path.endsWith("/capabilities"))
      return {
        generationEnabled: false,
        reviewEnabled: false,
        missing: ["billing"],
        validatorVersion: "validator-v1",
      };
    if (path.endsWith("/briefs?limit=20"))
      return { items: [], nextCursor: null };
    if (path.endsWith("/prospects?limit=20"))
      return { items: [], nextCursor: null };
    if (path.endsWith("/drafts?limit=20"))
      return { items: [draft], nextCursor: null };
    if (path.endsWith("/drafts/draft-1")) return draftLoad;
    if (path.endsWith("/drafts/draft-1/history?limit=30")) return history;
    if (path.endsWith("/drafts/draft-1/exports"))
      return { text: "Server-approved export text" };
    if (path.endsWith("/drafts/draft-2"))
      return {
        ...draftLoad,
        draft: { ...draftLoad.draft, id: "draft-2" },
      };
    if (path.endsWith("/drafts/draft-2/history?limit=30")) return history;
    if (path.endsWith("/drafts/draft-2/exports"))
      return { text: "Other draft approved text" };
    if (path.endsWith("/contexts/context-2"))
      return { ...context, id: "context-2" };
    throw new Error(`Unexpected request ${path}`);
  });
});
afterEach(cleanup);

describe("outbound Studio client", () => {
  it("keeps generation disabled when the server capability gate is closed", async () => {
    render(<OutboundStudio path="/studio/outbound/draft-1" notify={vi.fn()} />);
    await screen.findByText(
      /Generation is disabled until its provider and billing gates are ready/,
    );
    expect(
      screen
        .getAllByRole("button", { name: "Get step quote" })
        .every((button) => (button as HTMLButtonElement).disabled),
    ).toBe(true);
    expect(
      screen
        .getAllByRole("button", { name: "Get full set quote" })
        .every((button) => (button as HTMLButtonElement).disabled),
    ).toBe(true);
    expect(
      request.mock.calls.some(([path]) =>
        String(path).includes("generation-quotes"),
      ),
    ).toBe(false);
  });

  it("shows an initial-message review only for its requested slot and scope", async () => {
    const identity = {
      workspaceId: "workspace-1",
      draftId: "draft-1",
      slot: "initial" as const,
      textRevisionId: revision.id,
      contextId: "context-1",
      contextReviewVersion: 1,
      precedingRevisionIds: [],
      validatorVersion: "validator-v1",
    };
    const validation = {
      id: "validation-1",
      identity,
      status: "pass" as const,
      findings: [],
      mappings: [],
    };
    request.mockImplementation(async (path, init) => {
      if (path.endsWith("/capabilities"))
        return {
          generationEnabled: false,
          reviewEnabled: true,
          missing: [],
          validatorVersion: "validator-v1",
        };
      if (
        path.endsWith("/briefs?limit=20") ||
        path.endsWith("/prospects?limit=20")
      )
        return { items: [], nextCursor: null };
      if (path.endsWith("/drafts?limit=20"))
        return { items: [sequenceDraftLoad.draft], nextCursor: null };
      if (path.endsWith("/drafts/draft-1")) return sequenceDraftLoad;
      if (path.endsWith("/drafts/draft-1/history?limit=30")) return history;
      if (
        path.endsWith("/slots/initial/validations") &&
        init?.method === "POST"
      )
        return { result: validation };
      throw new Error(`Unexpected request ${path}`);
    });
    const view = render(
      <OutboundStudio path="/studio/outbound/draft-1" notify={vi.fn()} />,
    );
    fireEvent.click(
      (
        await screen.findAllByRole("button", { name: "Review this revision" })
      )[0],
    );

    const initialReview = await screen.findByRole("region", {
      name: "Initial message review",
    });
    expect(within(initialReview).getByText("Review: pass")).toBeTruthy();
    expect(
      screen.queryByRole("region", { name: "Follow up 1 review" }),
    ).toBeNull();
    expect(
      screen.queryByRole("region", { name: "Follow up 2 review" }),
    ).toBeNull();

    scope.value += 1;
    view.rerender(
      <OutboundStudio path="/studio/outbound/draft-1" notify={vi.fn()} />,
    );
    expect(
      screen.queryByRole("region", { name: "Initial message review" }),
    ).toBeNull();
  });

  it("keeps unavailable validation and retry attached to the reviewed slot", async () => {
    const identity = {
      workspaceId: "workspace-1",
      draftId: "draft-1",
      slot: "initial" as const,
      textRevisionId: revision.id,
      contextId: "context-1",
      contextReviewVersion: 1,
      precedingRevisionIds: [],
      validatorVersion: "validator-v1",
    };
    let validationReadCount = 0;
    request.mockImplementation(async (path, init) => {
      if (path.endsWith("/capabilities"))
        return {
          generationEnabled: false,
          reviewEnabled: true,
          missing: [],
          validatorVersion: "validator-v1",
        };
      if (
        path.endsWith("/briefs?limit=20") ||
        path.endsWith("/prospects?limit=20")
      )
        return { items: [], nextCursor: null };
      if (path.endsWith("/drafts?limit=20"))
        return { items: [sequenceDraftLoad.draft], nextCursor: null };
      if (path.endsWith("/drafts/draft-1")) return sequenceDraftLoad;
      if (path.endsWith("/drafts/draft-1/history?limit=30")) return history;
      if (
        path.endsWith("/slots/initial/validations") &&
        init?.method === "POST"
      )
        return {
          jobId: "review-job",
          validationId: "validation-1",
          cycle: 1,
        };
      if (path.endsWith("/validations/validation-1/retries"))
        return {
          jobId: "retry-job",
          validationId: "validation-1",
          cycle: 2,
        };
      if (path.endsWith("/jobs/review-job"))
        return {
          id: "review-job",
          kind: "validation",
          draftId: "draft-1",
          requestId: "validation-1",
          state: "succeeded",
        };
      if (path.endsWith("/jobs/retry-job"))
        return {
          id: "retry-job",
          kind: "validation",
          draftId: "draft-1",
          requestId: "validation-1",
          state: "succeeded",
        };
      if (path.endsWith("/validations/validation-1")) {
        validationReadCount += 1;
        if (validationReadCount === 1)
          return {
            id: "validation-1",
            kind: "validation",
            status: "unavailable",
            identity,
            result: null,
          };
        return {
          id: "validation-1",
          kind: "validation",
          status: "pass",
          identity,
          result: {
            id: "validation-1",
            identity,
            status: "pass",
            findings: [],
            mappings: [],
          },
        };
      }
      throw new Error(`Unexpected request ${path}`);
    });
    render(<OutboundStudio path="/studio/outbound/draft-1" notify={vi.fn()} />);
    fireEvent.click(
      (
        await screen.findAllByRole("button", { name: "Review this revision" })
      )[0],
    );

    const initialReview = await screen.findByRole("region", {
      name: "Initial message review",
    });
    expect(within(initialReview).getByText("Review: unavailable")).toBeTruthy();
    expect(
      screen.queryByRole("region", { name: "Follow up 1 review" }),
    ).toBeNull();
    expect(
      screen.queryByRole("region", { name: "Follow up 2 review" }),
    ).toBeNull();
    fireEvent.click(
      within(initialReview).getByRole("button", { name: "Retry this review" }),
    );
    await within(initialReview).findByText("Review: pass");
    expect(
      request.mock.calls.some(
        ([path, init]) =>
          String(path).endsWith("/validations/validation-1/retries") &&
          JSON.parse(String(init?.body)).expectedCycle === 1,
      ),
    ).toBe(true);
    expect(
      screen.queryByRole("region", { name: "Follow up 1 review" }),
    ).toBeNull();
  });

  it("does not copy an export after its workspace scope becomes stale", async () => {
    let resolveExport: ((value: { text: string }) => void) | undefined;
    const writeText = vi.fn(async () => undefined);
    const previousClipboard = Object.getOwnPropertyDescriptor(
      navigator,
      "clipboard",
    );
    Object.defineProperty(navigator, "clipboard", {
      configurable: true,
      value: { writeText },
    });
    request.mockImplementation(async (path) => {
      if (path.endsWith("/drafts/draft-1/exports"))
        return new Promise((resolve) => {
          resolveExport = resolve;
        });
      if (path.endsWith("/capabilities"))
        return {
          generationEnabled: false,
          reviewEnabled: false,
          missing: [],
          validatorVersion: "validator-v1",
        };
      if (
        path.endsWith("/briefs?limit=20") ||
        path.endsWith("/prospects?limit=20")
      )
        return { items: [], nextCursor: null };
      if (path.endsWith("/drafts?limit=20"))
        return { items: [draft], nextCursor: null };
      if (path.endsWith("/drafts/draft-1")) return draftLoad;
      if (path.endsWith("/drafts/draft-1/history?limit=30")) return history;
      throw new Error(`Unexpected request ${path}`);
    });
    try {
      render(
        <OutboundStudio path="/studio/outbound/draft-1" notify={vi.fn()} />,
      );
      fireEvent.click(
        await screen.findByRole("button", { name: "Copy approved export" }),
      );
      await waitFor(() => expect(resolveExport).toBeDefined());

      await act(async () => {
        scope.current = false;
        resolveExport?.({ text: "copy from the previous workspace" });
        await Promise.resolve();
      });

      expect(writeText).not.toHaveBeenCalled();
      expect(
        screen.queryByText("Approved text copied to clipboard."),
      ).toBeNull();
      expect(screen.queryByText("Copied")).toBeNull();
    } finally {
      if (previousClipboard)
        Object.defineProperty(navigator, "clipboard", previousClipboard);
      else Reflect.deleteProperty(navigator, "clipboard");
    }
  });

  it.each(["route", "workspace"] as const)(
    "ignores a late approved export after the %s changes",
    async (change) => {
      let resolveExport: ((value: { text: string }) => void) | undefined;
      const writeText = vi.fn().mockResolvedValue(undefined);
      const previousClipboard = Object.getOwnPropertyDescriptor(
        navigator,
        "clipboard",
      );
      Object.defineProperty(navigator, "clipboard", {
        configurable: true,
        value: { writeText },
      });
      request.mockImplementation(async (path) => {
        if (path.endsWith("/drafts/draft-1/exports"))
          return new Promise((resolve) => {
            resolveExport = resolve;
          });
        if (path.endsWith("/capabilities"))
          return {
            generationEnabled: false,
            reviewEnabled: false,
            missing: [],
            validatorVersion: "validator-v1",
          };
        if (
          path.endsWith("/briefs?limit=20") ||
          path.endsWith("/prospects?limit=20")
        )
          return { items: [], nextCursor: null };
        if (path.endsWith("/drafts?limit=20"))
          return { items: [draft], nextCursor: null };
        if (path.endsWith("/drafts/draft-1")) return draftLoad;
        if (path.endsWith("/drafts/draft-1/history?limit=30")) return history;
        if (path.endsWith("/drafts/draft-2"))
          return {
            ...draftLoad,
            draft: { ...draftLoad.draft, id: "draft-2" },
          };
        if (path.endsWith("/drafts/draft-2/history?limit=30")) return history;
        throw new Error(`Unexpected request ${path}`);
      });
      try {
        const view = render(
          <OutboundStudio path="/studio/outbound/draft-1" notify={vi.fn()} />,
        );
        fireEvent.click(
          await screen.findByRole("button", { name: "Copy approved export" }),
        );
        await waitFor(() => expect(resolveExport).toBeDefined());

        if (change === "route") {
          view.rerender(
            <OutboundStudio path="/studio/outbound/draft-2" notify={vi.fn()} />,
          );
          await waitFor(() =>
            expect(
              request.mock.calls.some(([path]) =>
                String(path).endsWith("/drafts/draft-2"),
              ),
            ).toBe(true),
          );
        } else {
          scope.workspaceId = "workspace-2";
          scope.actorId = "actor-2";
          scope.value += 1;
          view.rerender(
            <OutboundStudio path="/studio/outbound/draft-1" notify={vi.fn()} />,
          );
        }

        await act(async () => {
          resolveExport?.({ text: "late approval from previous identity" });
          await Promise.resolve();
        });

        expect(writeText).not.toHaveBeenCalled();
        expect(screen.queryByLabelText("Approved export text")).toBeNull();
      } finally {
        if (previousClipboard)
          Object.defineProperty(navigator, "clipboard", previousClipboard);
        else Reflect.deleteProperty(navigator, "clipboard");
      }
    },
  );

  it("always shows the exact approved preview after successful export and copy", async () => {
    const approvedText =
      "Server-approved first message\n\nServer-approved follow-up";
    const writeText = vi.fn().mockResolvedValue(undefined);
    const previousClipboard = Object.getOwnPropertyDescriptor(
      navigator,
      "clipboard",
    );
    Object.defineProperty(navigator, "clipboard", {
      configurable: true,
      value: { writeText },
    });
    request.mockImplementation(async (path) => {
      if (path.endsWith("/drafts/draft-1/exports"))
        return { text: approvedText };
      if (path.endsWith("/capabilities"))
        return {
          generationEnabled: false,
          reviewEnabled: false,
          missing: [],
          validatorVersion: "validator-v1",
        };
      if (
        path.endsWith("/briefs?limit=20") ||
        path.endsWith("/prospects?limit=20")
      )
        return { items: [], nextCursor: null };
      if (path.endsWith("/drafts?limit=20"))
        return { items: [draft], nextCursor: null };
      if (path.endsWith("/drafts/draft-1")) return draftLoad;
      if (path.endsWith("/drafts/draft-1/history?limit=30")) return history;
      throw new Error(`Unexpected request ${path}`);
    });
    try {
      render(
        <OutboundStudio path="/studio/outbound/draft-1" notify={vi.fn()} />,
      );
      fireEvent.click(
        await screen.findByRole("button", { name: "Copy approved export" }),
      );

      const preview = (await screen.findByLabelText(
        "Approved export text",
      )) as HTMLTextAreaElement;
      expect(preview.value).toBe(approvedText);
      expect(writeText).toHaveBeenCalledWith(approvedText);
      expect(
        await screen.findByText(
          "Approved text copied to clipboard. The approved preview remains available below.",
        ),
      ).toBeTruthy();
      expect(screen.getByText("Copied")).toBeTruthy();
    } finally {
      if (previousClipboard)
        Object.defineProperty(navigator, "clipboard", previousClipboard);
      else Reflect.deleteProperty(navigator, "clipboard");
    }
  });

  it("keeps a manual preview and denied-clipboard guidance after export succeeds", async () => {
    const approvedText = "Approved without system clipboard";
    const writeText = vi
      .fn<() => Promise<void>>()
      .mockRejectedValue(new Error("Clipboard denied"));
    const previousClipboard = Object.getOwnPropertyDescriptor(
      navigator,
      "clipboard",
    );
    Object.defineProperty(navigator, "clipboard", {
      configurable: true,
      value: { writeText },
    });
    request.mockImplementation(async (path) => {
      if (path.endsWith("/drafts/draft-1/exports"))
        return { text: approvedText };
      if (path.endsWith("/capabilities"))
        return {
          generationEnabled: false,
          reviewEnabled: false,
          missing: [],
          validatorVersion: "validator-v1",
        };
      if (
        path.endsWith("/briefs?limit=20") ||
        path.endsWith("/prospects?limit=20")
      )
        return { items: [], nextCursor: null };
      if (path.endsWith("/drafts?limit=20"))
        return { items: [draft], nextCursor: null };
      if (path.endsWith("/drafts/draft-1")) return draftLoad;
      if (path.endsWith("/drafts/draft-1/history?limit=30")) return history;
      throw new Error(`Unexpected request ${path}`);
    });
    try {
      render(
        <OutboundStudio path="/studio/outbound/draft-1" notify={vi.fn()} />,
      );
      fireEvent.click(
        await screen.findByRole("button", { name: "Copy approved export" }),
      );

      expect(
        (
          (await screen.findByLabelText(
            "Approved export text",
          )) as HTMLTextAreaElement
        ).value,
      ).toBe(approvedText);
      expect(
        await screen.findByText(
          "Clipboard is unavailable. Select the approved text below and copy it.",
        ),
      ).toBeTruthy();
      expect(writeText).toHaveBeenCalledWith(approvedText);
    } finally {
      if (previousClipboard)
        Object.defineProperty(navigator, "clipboard", previousClipboard);
      else Reflect.deleteProperty(navigator, "clipboard");
    }
  });

  it("hides the approved preview when editor text or export scope changes", async () => {
    const previousClipboard = Object.getOwnPropertyDescriptor(
      navigator,
      "clipboard",
    );
    Object.defineProperty(navigator, "clipboard", {
      configurable: true,
      value: { writeText: vi.fn().mockResolvedValue(undefined) },
    });
    try {
      render(
        <OutboundStudio path="/studio/outbound/draft-1" notify={vi.fn()} />,
      );
      const exportButton = await screen.findByRole("button", {
        name: "Copy approved export",
      });
      fireEvent.click(exportButton);
      expect(await screen.findByLabelText("Approved export text")).toBeTruthy();

      fireEvent.change(screen.getByLabelText("Export scope"), {
        target: { value: "step" },
      });
      expect(screen.queryByLabelText("Approved export text")).toBeNull();

      fireEvent.change(screen.getByLabelText("Export scope"), {
        target: { value: "sequence" },
      });
      fireEvent.click(exportButton);
      expect(await screen.findByLabelText("Approved export text")).toBeTruthy();

      fireEvent.change(
        screen.getByRole("textbox", { name: /Initial message text/ }),
        { target: { value: "Edited after approval" } },
      );
      expect(screen.queryByLabelText("Approved export text")).toBeNull();
    } finally {
      if (previousClipboard)
        Object.defineProperty(navigator, "clipboard", previousClipboard);
      else Reflect.deleteProperty(navigator, "clipboard");
    }
  });

  it("hides the approved preview when the selected context changes", async () => {
    const previousClipboard = Object.getOwnPropertyDescriptor(
      navigator,
      "clipboard",
    );
    Object.defineProperty(navigator, "clipboard", {
      configurable: true,
      value: { writeText: vi.fn().mockResolvedValue(undefined) },
    });
    try {
      const view = render(
        <OutboundStudio path="/studio/outbound/draft-1" notify={vi.fn()} />,
      );
      fireEvent.click(
        await screen.findByRole("button", { name: "Copy approved export" }),
      );
      expect(await screen.findByLabelText("Approved export text")).toBeTruthy();

      scope.query = "contextId=context-2";
      view.rerender(
        <OutboundStudio path="/studio/outbound/draft-1" notify={vi.fn()} />,
      );

      await waitFor(() =>
        expect(
          request.mock.calls.some(([path]) =>
            String(path).endsWith("/contexts/context-2"),
          ),
        ).toBe(true),
      );
      expect(screen.queryByLabelText("Approved export text")).toBeNull();
    } finally {
      if (previousClipboard)
        Object.defineProperty(navigator, "clipboard", previousClipboard);
      else Reflect.deleteProperty(navigator, "clipboard");
    }
  });

  it("resumes a URL-addressed context and requires the active validator before confirmation", async () => {
    scope.query = "contextId=context-1";
    let reviewed = false;
    request.mockImplementation(async (path, init) => {
      if (path.endsWith("/capabilities"))
        return {
          generationEnabled: false,
          reviewEnabled: true,
          missing: [],
          validatorVersion: "validator-v1",
        };
      if (
        path.endsWith("/briefs?limit=20") ||
        path.endsWith("/prospects?limit=20")
      )
        return { items: [], nextCursor: null };
      if (path.endsWith("/drafts?limit=20"))
        return { items: [], nextCursor: null };
      if (
        path.endsWith("/contexts/context-1/reviews") &&
        init?.method === "POST"
      )
        return { job: { id: "review-job" } };
      if (path.endsWith("/jobs/review-job"))
        return {
          id: "review-job",
          kind: "context_review",
          draftId: null,
          requestId: "validation-1",
          state: "succeeded",
        };
      if (path.endsWith("/validations/validation-1"))
        return {
          id: "validation-1",
          kind: "context_review",
          status: "pass",
          identity: {
            contextId: "context-1",
            digest: "a".repeat(64),
            reviewerVersion: "validator-v1",
          },
          context: { ...context, reviewerVersion: "validator-old" },
        };
      if (path.endsWith("/contexts/context-1"))
        return reviewed
          ? { ...context, confirmedReviewVersion: null }
          : { ...context, reviewerVersion: "validator-old" };
      throw new Error(`Unexpected request ${path}`);
    });
    render(<OutboundStudio path="/studio/outbound" notify={vi.fn()} />);
    expect(
      await screen.findByText(/Review again with the current validator/),
    ).toBeTruthy();
    expect(
      screen.queryByRole("button", { name: "Confirm this clear context" }),
    ).toBeNull();
    expect(
      request.mock.calls.some(([path]) =>
        String(path).endsWith("/contexts/context-1"),
      ),
    ).toBe(true);
    fireEvent.click(
      screen.getByRole("button", { name: "Review with current validator" }),
    );
    reviewed = true;
    expect(
      await screen.findByRole("button", { name: "Confirm this clear context" }),
    ).toBeTruthy();
  });

  it("clears an unavailable context URL pointer without displaying foreign context data", async () => {
    scope.query = "contextId=foreign-context";
    request.mockImplementation(async (path) => {
      if (path.endsWith("/capabilities"))
        return {
          generationEnabled: false,
          reviewEnabled: true,
          missing: [],
          validatorVersion: "validator-v1",
        };
      if (
        path.endsWith("/briefs?limit=20") ||
        path.endsWith("/prospects?limit=20") ||
        path.endsWith("/drafts?limit=20")
      )
        return { items: [], nextCursor: null };
      if (path.endsWith("/contexts/foreign-context"))
        throw Object.assign(new Error("Not found"), { status: 404 });
      throw new Error(`Unexpected request ${path}`);
    });
    render(<OutboundStudio path="/studio/outbound" notify={vi.fn()} />);
    await waitFor(() =>
      expect(
        request.mock.calls.some(([path]) =>
          String(path).endsWith("/contexts/foreign-context"),
        ),
      ).toBe(true),
    );
    expect(
      await screen.findByText(
        "This saved context is unavailable in the current workspace.",
      ),
    ).toBeTruthy();
    expect(
      request.mock.calls.find(([path]) =>
        String(path).endsWith("/contexts/foreign-context"),
      )?.[2],
    ).toEqual({ refreshOnNotFound: false });
    expect(screen.queryByText("Context review · clear")).toBeNull();
    expect(replace).toHaveBeenCalledWith("/studio/outbound", {
      scroll: false,
    });
  });

  it("shows an unavailable saved draft without retrying workspace bootstrap", async () => {
    request.mockImplementation(async (path) => {
      if (String(path).endsWith("/capabilities"))
        return {
          generationEnabled: false,
          reviewEnabled: false,
          missing: [],
          validatorVersion: "validator-v1",
        };
      if (
        String(path).endsWith("/briefs?limit=20") ||
        String(path).endsWith("/prospects?limit=20") ||
        String(path).endsWith("/drafts?limit=20")
      )
        return { items: [], nextCursor: null };
      if (
        String(path).endsWith("/drafts/foreign-draft") ||
        String(path).endsWith("/drafts/foreign-draft/history?limit=30")
      )
        throw Object.assign(new Error("Not found"), { status: 404 });
      throw new Error(`Unexpected request ${path}`);
    });

    render(
      <OutboundStudio path="/studio/outbound/foreign-draft" notify={vi.fn()} />,
    );

    expect((await screen.findByRole("alert")).textContent).toContain(
      "Not found",
    );
    expect(await screen.findByText("Saved draft unavailable.")).toBeTruthy();
    expect(screen.queryByText("Loading saved draft…")).toBeNull();
    await waitFor(() => {
      const draftReads = request.mock.calls.filter(([path]) =>
        String(path).includes("/drafts/foreign-draft"),
      );
      expect(draftReads).toHaveLength(2);
      expect(
        draftReads.every(([, , options]) =>
          Boolean(options && options.refreshOnNotFound === false),
        ),
      ).toBe(true);
    });
  });

  it("keeps a draft 404 visible when the initial lists resolve afterward", async () => {
    let resolveLists!: () => void;
    const listsReady = new Promise<void>((resolve) => {
      resolveLists = resolve;
    });
    request.mockImplementation(async (path) => {
      if (String(path).endsWith("/capabilities")) {
        await listsReady;
        return {
          generationEnabled: false,
          reviewEnabled: false,
          missing: [],
          validatorVersion: "validator-v1",
        };
      }
      if (
        String(path).endsWith("/briefs?limit=20") ||
        String(path).endsWith("/prospects?limit=20") ||
        String(path).endsWith("/drafts?limit=20")
      ) {
        await listsReady;
        return { items: [], nextCursor: null };
      }
      if (
        String(path).endsWith("/drafts/foreign-draft") ||
        String(path).endsWith("/drafts/foreign-draft/history?limit=30")
      )
        throw Object.assign(new Error("Not found"), { status: 404 });
      throw new Error(`Unexpected request ${path}`);
    });

    render(
      <OutboundStudio path="/studio/outbound/foreign-draft" notify={vi.fn()} />,
    );

    expect((await screen.findByRole("alert")).textContent).toContain(
      "Not found",
    );
    expect(await screen.findByText("Saved draft unavailable.")).toBeTruthy();
    expect(screen.queryByText("Loading saved draft…")).toBeNull();

    await act(async () => resolveLists());

    await waitFor(() =>
      expect(screen.queryByText("Saving or checking workspace…")).toBeNull(),
    );
    expect(screen.getByRole("alert").textContent).toContain("Not found");
    expect(screen.getByText("Saved draft unavailable.")).toBeTruthy();
    expect(screen.queryByText("Loading saved draft…")).toBeNull();
    expect(
      screen.getByRole("button", { name: "All outbound drafts" }),
    ).toBeTruthy();
  });

  it("shows the server quote and requires a separate generation confirmation", async () => {
    request.mockImplementation(async (path, init) => {
      if (path.endsWith("/capabilities"))
        return {
          generationEnabled: true,
          reviewEnabled: true,
          missing: [],
          validatorVersion: "validator-v1",
        };
      if (
        path.endsWith("/briefs?limit=20") ||
        path.endsWith("/prospects?limit=20")
      )
        return { items: [], nextCursor: null };
      if (path.endsWith("/drafts?limit=20"))
        return { items: [draft], nextCursor: null };
      if (path.endsWith("/drafts/draft-1")) return draftLoad;
      if (path.endsWith("/drafts/draft-1/history?limit=30")) return history;
      if (path.endsWith("/generation-quotes") && init?.method === "POST")
        return {
          token: "opaque-quote-token",
          amount: "8",
          expiresAt: "2030-01-01T00:00:00.000Z",
        };
      if (
        path.endsWith("/drafts/draft-1/generations") &&
        init?.method === "POST"
      )
        return { id: "job-1", state: "queued" };
      if (path.endsWith("/jobs/job-1"))
        return {
          id: "job-1",
          kind: "generation",
          draftId: "draft-1",
          requestId: "generation-request-1",
          state: "succeeded",
          attemptCount: 1,
          cycle: 1,
        };
      throw new Error(`Unexpected request ${path}`);
    });
    render(<OutboundStudio path="/studio/outbound/draft-1" notify={vi.fn()} />);
    fireEvent.click(
      (await screen.findAllByRole("button", { name: "Get step quote" }))[0],
    );
    await screen.findByText(/Quote: 8 credits/);
    expect(
      request.mock.calls.some(([path]) =>
        String(path).endsWith("/generations"),
      ),
    ).toBe(false);
    fireEvent.click(
      screen.getByRole("button", {
        name: "Confirm and generate · 8 credits",
      }),
    );
    await screen.findByText(/Work status: succeeded/, {}, { timeout: 3000 });
    expect(
      request.mock.calls.some(([path]) =>
        String(path).endsWith("/drafts/draft-1/generations"),
      ),
    ).toBe(true);
  });

  it("keeps a timed-out generation addressable and checks the same job without another POST", async () => {
    let generationPosts = 0;
    let jobCompleted = false;
    request.mockImplementation(async (path, init) => {
      if (path.endsWith("/capabilities"))
        return {
          generationEnabled: true,
          reviewEnabled: true,
          missing: [],
          validatorVersion: "validator-v1",
        };
      if (
        path.endsWith("/briefs?limit=20") ||
        path.endsWith("/prospects?limit=20")
      )
        return { items: [], nextCursor: null };
      if (path.endsWith("/drafts?limit=20"))
        return { items: [draft], nextCursor: null };
      if (path.endsWith("/drafts/draft-1")) return draftLoad;
      if (path.endsWith("/drafts/draft-1/history?limit=30")) return history;
      if (path.endsWith("/generation-quotes") && init?.method === "POST")
        return {
          token: "opaque-quote-token",
          amount: "8",
          expiresAt: "2030-01-01T00:00:00.000Z",
        };
      if (
        path.endsWith("/drafts/draft-1/generations") &&
        init?.method === "POST"
      ) {
        generationPosts += 1;
        return { id: "long-job", state: "queued" };
      }
      if (path.endsWith("/jobs/long-job")) {
        return {
          id: "long-job",
          kind: "generation",
          draftId: "draft-1",
          requestId: "generation-request-1",
          state: jobCompleted ? "succeeded" : "queued",
          deadline: new Date(currentTime + 120_000).toISOString(),
        };
      }
      throw new Error(`Unexpected request ${path}`);
    });
    render(<OutboundStudio path="/studio/outbound/draft-1" notify={vi.fn()} />);
    fireEvent.click(
      (await screen.findAllByRole("button", { name: "Get step quote" }))[0],
    );
    await screen.findByText(/Quote: 8 credits/);
    let elapsedMs = 0;
    const currentTime = Date.now();
    const dateNow = vi
      .spyOn(Date, "now")
      .mockImplementation(() => currentTime + elapsedMs);
    const setTimeout = vi
      .spyOn(window, "setTimeout")
      .mockImplementation((handler, delay) => {
        elapsedMs += Number(delay ?? 0);
        queueMicrotask(() => {
          if (typeof handler === "function") handler();
        });
        return 0 as never;
      });
    try {
      await act(async () => {
        fireEvent.click(
          screen.getByRole("button", {
            name: "Confirm and generate · 8 credits",
          }),
        );
        await Promise.resolve();
        for (let turn = 0; turn < 500; turn += 1) {
          if (
            screen.queryByText(
              "This job is still running. Its status is saved in this URL.",
            )
          )
            break;
          await Promise.resolve();
        }
      });
      expect(
        screen.getByText(
          "This job is still running. Its status is saved in this URL.",
        ),
      ).toBeTruthy();
      expect(screen.getByRole("button", { name: "Check status" })).toBeTruthy();
      const quoteButton = screen.getAllByRole("button", {
        name: "Get step quote",
      })[0] as HTMLButtonElement;
      expect(quoteButton.disabled).toBe(true);
      quoteButton.disabled = false;
      fireEvent.click(quoteButton);
      await act(async () => {
        await Promise.resolve();
      });
      expect(
        request.mock.calls.filter(([path]) =>
          String(path).endsWith("/generation-quotes"),
        ),
      ).toHaveLength(1);
      const reviewButton = screen.getAllByRole("button", {
        name: "Review this revision",
      })[0] as HTMLButtonElement;
      expect(reviewButton.disabled).toBe(true);
      reviewButton.disabled = false;
      fireEvent.click(reviewButton);
      await act(async () => {
        await Promise.resolve();
      });
      expect(
        request.mock.calls.some(
          ([path, init]) =>
            String(path).endsWith("/slots/initial/validations") &&
            init?.method === "POST",
        ),
      ).toBe(false);
      expect(replace).toHaveBeenCalledWith(
        "/studio/outbound/draft-1?jobId=long-job",
        { scroll: false },
      );
      expect(generationPosts).toBe(1);
      expect(elapsedMs).toBeGreaterThanOrEqual(120_000);

      jobCompleted = true;
      fireEvent.click(screen.getByRole("button", { name: "Check status" }));
      await act(async () => {
        await Promise.resolve();
      });
      expect(screen.getByText(/Work status: succeeded/)).toBeTruthy();
      expect(generationPosts).toBe(1);
    } finally {
      setTimeout.mockRestore();
      dateNow.mockRestore();
    }
  });

  it("resumes a URL-addressed job after reload without posting a new generation", async () => {
    scope.query = "jobId=saved-job";
    let draftReads = 0;
    let jobReads = 0;
    request.mockImplementation(async (path) => {
      if (path.endsWith("/capabilities"))
        return {
          generationEnabled: false,
          reviewEnabled: false,
          missing: [],
          validatorVersion: "validator-v1",
        };
      if (
        path.endsWith("/briefs?limit=20") ||
        path.endsWith("/prospects?limit=20")
      )
        return { items: [], nextCursor: null };
      if (path.endsWith("/drafts?limit=20"))
        return { items: [draft], nextCursor: null };
      if (path.endsWith("/drafts/draft-1")) {
        draftReads += 1;
        return draftLoad;
      }
      if (path.endsWith("/drafts/draft-1/history?limit=30")) return history;
      if (path.endsWith("/jobs/saved-job")) {
        jobReads += 1;
        return {
          id: "saved-job",
          kind: "generation",
          draftId: "draft-1",
          requestId: "generation-request-1",
          state: jobReads === 1 ? "queued" : "succeeded",
        };
      }
      throw new Error(`Unexpected request ${path}`);
    });
    render(<OutboundStudio path="/studio/outbound/draft-1" notify={vi.fn()} />);
    await screen.findByText(/Work status: succeeded/, {}, { timeout: 3000 });
    await waitFor(() => expect(draftReads).toBeGreaterThan(1));
    expect(jobReads).toBeGreaterThan(1);
    expect(
      request.mock.calls.some(([path]) =>
        String(path).endsWith("/drafts/draft-1/generations"),
      ),
    ).toBe(false);
    expect(replace).toHaveBeenCalledWith("/studio/outbound/draft-1", {
      scroll: false,
    });
  });

  it("resumes validation only when the persisted identity matches the open revision", async () => {
    scope.query = "jobId=saved-validation";
    const identity = {
      workspaceId: "workspace-1",
      draftId: "draft-1",
      slot: "initial" as const,
      textRevisionId: revision.id,
      contextId: "context-1",
      contextReviewVersion: 1,
      precedingRevisionIds: [],
      validatorVersion: "validator-v1",
    };
    const result = {
      id: "validation-1",
      identity,
      status: "pass",
      findings: [],
      mappings: [],
    };
    request.mockImplementation(async (path) => {
      if (path.endsWith("/capabilities"))
        return {
          generationEnabled: false,
          reviewEnabled: true,
          missing: [],
          validatorVersion: "validator-v1",
        };
      if (
        path.endsWith("/briefs?limit=20") ||
        path.endsWith("/prospects?limit=20")
      )
        return { items: [], nextCursor: null };
      if (path.endsWith("/drafts?limit=20"))
        return { items: [draft], nextCursor: null };
      if (path.endsWith("/drafts/draft-1")) return draftLoad;
      if (path.endsWith("/drafts/draft-1/history?limit=30")) return history;
      if (path.endsWith("/jobs/saved-validation"))
        return {
          id: "saved-validation",
          kind: "validation",
          draftId: "draft-1",
          requestId: "validation-1",
          cycle: 2,
          state: "succeeded",
        };
      if (path.endsWith("/validations/validation-1"))
        return {
          id: "validation-1",
          kind: "validation",
          status: "pass",
          identity,
          result,
        };
      throw new Error(`Unexpected request ${path}`);
    });
    render(<OutboundStudio path="/studio/outbound/draft-1" notify={vi.fn()} />);
    const review = await screen.findByRole("region", {
      name: "Initial message review",
    });
    expect(within(review).getByText("Review: pass")).toBeTruthy();
    expect(
      request.mock.calls.some(
        ([path, init]) =>
          String(path).endsWith("/slots/initial/validations") &&
          init?.method === "POST",
      ),
    ).toBe(false);
  });

  it("resumes a draft-route context review from persisted metadata without a context URL", async () => {
    scope.query = "jobId=saved-context-review";
    const alternateContext = {
      ...context,
      id: "context-2",
      confirmedReviewVersion: null,
      reviewerVersion: "validator-v1",
    };
    request.mockImplementation(async (path) => {
      if (path.endsWith("/capabilities"))
        return {
          generationEnabled: false,
          reviewEnabled: true,
          missing: [],
          validatorVersion: "validator-v1",
        };
      if (
        path.endsWith("/briefs?limit=20") ||
        path.endsWith("/prospects?limit=20")
      )
        return { items: [], nextCursor: null };
      if (path.endsWith("/drafts?limit=20"))
        return { items: [draft], nextCursor: null };
      if (path.endsWith("/drafts/draft-1")) return draftLoad;
      if (path.endsWith("/drafts/draft-1/history?limit=30")) return history;
      if (path.endsWith("/jobs/saved-context-review"))
        return {
          id: "saved-context-review",
          kind: "context_review",
          draftId: null,
          requestId: "context-review-validation",
          state: "succeeded",
        };
      if (path.endsWith("/validations/context-review-validation"))
        return {
          id: "context-review-validation",
          kind: "context_review",
          status: "pass",
          identity: {
            contextId: "context-2",
            digest: "c".repeat(64),
            reviewerVersion: "validator-v1",
          },
          context: alternateContext,
        };
      if (path.endsWith("/contexts/context-2")) return alternateContext;
      throw new Error(`Unexpected request ${path}`);
    });
    render(<OutboundStudio path="/studio/outbound/draft-1" notify={vi.fn()} />);
    expect(
      await screen.findByRole("heading", { name: "Context review · clear" }),
    ).toBeTruthy();
    expect(screen.getByText(/Work status: succeeded/)).toBeTruthy();
    expect(screen.queryByRole("alert")).toBeNull();
    expect(replace).toHaveBeenCalledWith(
      "/studio/outbound/draft-1?contextId=context-2",
      { scroll: false },
    );
  });

  it("drops a saved job from another draft before showing its status", async () => {
    scope.query = "jobId=foreign-job";
    request.mockImplementation(async (path) => {
      if (path.endsWith("/capabilities"))
        return {
          generationEnabled: false,
          reviewEnabled: false,
          missing: [],
          validatorVersion: "validator-v1",
        };
      if (
        path.endsWith("/briefs?limit=20") ||
        path.endsWith("/prospects?limit=20")
      )
        return { items: [], nextCursor: null };
      if (path.endsWith("/drafts?limit=20"))
        return { items: [draft], nextCursor: null };
      if (path.endsWith("/drafts/draft-1")) return draftLoad;
      if (path.endsWith("/drafts/draft-1/history?limit=30")) return history;
      if (path.endsWith("/jobs/foreign-job"))
        return {
          id: "foreign-job",
          kind: "generation",
          draftId: "draft-2",
          requestId: "foreign-request",
          state: "succeeded",
        };
      throw new Error(`Unexpected request ${path}`);
    });
    render(<OutboundStudio path="/studio/outbound/draft-1" notify={vi.fn()} />);
    expect((await screen.findByRole("alert")).textContent).toContain(
      "This saved job does not belong to the open draft.",
    );
    expect(screen.queryByText(/Work status:/)).toBeNull();
    expect(
      request.mock.calls.some(([path]) =>
        String(path).endsWith("/drafts/draft-1/generations"),
      ),
    ).toBe(false);
  });

  it("ignores a late status response from a replaced job URL", async () => {
    scope.query = "jobId=old-job";
    let resolveOldJob!: (status: unknown) => void;
    request.mockImplementation(async (path) => {
      if (path.endsWith("/capabilities"))
        return {
          generationEnabled: false,
          reviewEnabled: false,
          missing: [],
          validatorVersion: "validator-v1",
        };
      if (
        path.endsWith("/briefs?limit=20") ||
        path.endsWith("/prospects?limit=20")
      )
        return { items: [], nextCursor: null };
      if (path.endsWith("/drafts?limit=20"))
        return { items: [draft], nextCursor: null };
      if (path.endsWith("/drafts/draft-1")) return draftLoad;
      if (path.endsWith("/drafts/draft-1/history?limit=30")) return history;
      if (path.endsWith("/jobs/old-job"))
        return new Promise((resolve) => {
          resolveOldJob = resolve;
        });
      if (path.endsWith("/jobs/new-job"))
        return {
          id: "new-job",
          kind: "generation",
          draftId: "draft-1",
          requestId: "new-request",
          state: "succeeded",
        };
      throw new Error(`Unexpected request ${path}`);
    });
    const view = render(
      <OutboundStudio path="/studio/outbound/draft-1" notify={vi.fn()} />,
    );
    await waitFor(() => expect(resolveOldJob).toBeDefined());
    scope.query = "jobId=new-job";
    view.rerender(
      <OutboundStudio path="/studio/outbound/draft-1" notify={vi.fn()} />,
    );
    await screen.findByText(/Work status: succeeded/);
    await act(async () => {
      resolveOldJob({
        id: "old-job",
        kind: "generation",
        draftId: "draft-1",
        requestId: "old-request",
        state: "failed",
      });
      await Promise.resolve();
    });
    expect(screen.getByText(/Work status: succeeded/)).toBeTruthy();
    expect(screen.queryByText(/Work status: failed/)).toBeNull();
  });

  it("does not apply a terminal validation lookup after another job replaces it", async () => {
    scope.query = "jobId=old-validation-job";
    let resolveValidation!: (status: unknown) => void;
    const oldIdentity = {
      workspaceId: "workspace-1",
      draftId: "draft-1",
      slot: "initial" as const,
      textRevisionId: revision.id,
      contextId: "context-1",
      contextReviewVersion: 1,
      precedingRevisionIds: [],
      validatorVersion: "validator-v1",
    };
    request.mockImplementation(async (path) => {
      if (path.endsWith("/capabilities"))
        return {
          generationEnabled: false,
          reviewEnabled: true,
          missing: [],
          validatorVersion: "validator-v1",
        };
      if (
        path.endsWith("/briefs?limit=20") ||
        path.endsWith("/prospects?limit=20")
      )
        return { items: [], nextCursor: null };
      if (path.endsWith("/drafts?limit=20"))
        return { items: [draft], nextCursor: null };
      if (path.endsWith("/drafts/draft-1")) return draftLoad;
      if (path.endsWith("/drafts/draft-1/history?limit=30")) return history;
      if (path.endsWith("/jobs/old-validation-job"))
        return {
          id: "old-validation-job",
          kind: "validation",
          draftId: "draft-1",
          requestId: "old-validation",
          state: "succeeded",
        };
      if (path.endsWith("/validations/old-validation"))
        return new Promise((resolve) => {
          resolveValidation = resolve;
        });
      if (path.endsWith("/jobs/new-job"))
        return {
          id: "new-job",
          kind: "generation",
          draftId: "draft-1",
          requestId: "new-generation",
          state: "succeeded",
        };
      throw new Error(`Unexpected request ${path}`);
    });
    const view = render(
      <OutboundStudio path="/studio/outbound/draft-1" notify={vi.fn()} />,
    );
    await waitFor(() => expect(resolveValidation).toBeDefined());
    scope.query = "jobId=new-job";
    view.rerender(
      <OutboundStudio path="/studio/outbound/draft-1" notify={vi.fn()} />,
    );
    await screen.findByText(/Work status: succeeded/);
    await act(async () => {
      resolveValidation({
        id: "old-validation",
        kind: "validation",
        status: "pass",
        identity: oldIdentity,
        result: {
          id: "old-validation",
          identity: oldIdentity,
          status: "pass",
          findings: [],
          mappings: [],
        },
      });
      await Promise.resolve();
    });
    expect(screen.getByText(/Work status: succeeded/)).toBeTruthy();
    expect(
      screen.queryByRole("region", { name: "Initial message review" }),
    ).toBeNull();
  });

  it.each([
    ["initial validation", false],
    ["validation retry", true],
  ])(
    "fences an initiated %s result after a newer job finishes",
    async (_label, retry) => {
      let resolveOldValidation!: (status: unknown) => void;
      const identity = {
        workspaceId: "workspace-1",
        draftId: "draft-1",
        slot: "initial" as const,
        textRevisionId: revision.id,
        contextId: "context-1",
        contextReviewVersion: 1,
        precedingRevisionIds: [],
        validatorVersion: "validator-v1",
      };
      const oldResult = {
        id: "validation-old",
        identity,
        status: "pass",
        findings: [],
        mappings: [],
      };
      request.mockImplementation(async (path, init) => {
        if (path.endsWith("/capabilities"))
          return {
            generationEnabled: false,
            reviewEnabled: true,
            missing: [],
            validatorVersion: "validator-v1",
          };
        if (
          path.endsWith("/briefs?limit=20") ||
          path.endsWith("/prospects?limit=20")
        )
          return { items: [], nextCursor: null };
        if (path.endsWith("/drafts?limit=20"))
          return { items: [draft], nextCursor: null };
        if (path.endsWith("/drafts/draft-1")) return draftLoad;
        if (path.endsWith("/drafts/draft-1/history?limit=30")) return history;
        if (
          path.endsWith("/slots/initial/validations") &&
          init?.method === "POST"
        )
          return retry
            ? {
                result: {
                  ...oldResult,
                  status: "unavailable",
                },
              }
            : {
                jobId: "old-initiated-job",
                validationId: "validation-old",
                cycle: 1,
              };
        if (
          path.endsWith("/validations/validation-old/retries") &&
          init?.method === "POST"
        )
          return {
            jobId: "old-initiated-job",
            validationId: "validation-old",
            cycle: 2,
          };
        if (path.endsWith("/jobs/old-initiated-job"))
          return {
            id: "old-initiated-job",
            kind: "validation",
            draftId: "draft-1",
            requestId: "validation-old",
            state: "succeeded",
          };
        if (path.endsWith("/validations/validation-old"))
          return new Promise((resolve) => {
            resolveOldValidation = resolve;
          });
        if (path.endsWith("/jobs/new-job"))
          return {
            id: "new-job",
            kind: "generation",
            draftId: "draft-1",
            requestId: "new-generation",
            state: "succeeded",
          };
        throw new Error(`Unexpected request ${path}`);
      });
      const view = render(
        <OutboundStudio path="/studio/outbound/draft-1" notify={vi.fn()} />,
      );
      fireEvent.click(
        (
          await screen.findAllByRole("button", { name: "Review this revision" })
        )[0],
      );
      if (retry) {
        fireEvent.click(
          await screen.findByRole("button", { name: "Retry this review" }),
        );
      }
      await waitFor(() => expect(resolveOldValidation).toBeDefined());

      scope.query = "jobId=new-job";
      view.rerender(
        <OutboundStudio path="/studio/outbound/draft-1" notify={vi.fn()} />,
      );
      await screen.findByText(/Work status: succeeded/);
      await act(async () => {
        resolveOldValidation({
          id: "validation-old",
          kind: "validation",
          status: "pass",
          identity,
          result: oldResult,
        });
        await Promise.resolve();
      });

      expect(screen.getByText(/Work status: succeeded/)).toBeTruthy();
      expect(
        screen.queryByRole("region", { name: "Initial message review" }),
      ).toBeNull();
    },
  );

  it("does not apply an old context lookup after a newer job finishes", async () => {
    scope.query = "jobId=old-context-job";
    let resolveContext!: (context: unknown) => void;
    const oldContext = {
      ...context,
      id: "context-2",
      confirmedReviewVersion: null,
    };
    const reviewStatus = {
      id: "old-context-validation",
      kind: "context_review",
      status: "pass",
      identity: {
        contextId: "context-2",
        digest: "d".repeat(64),
        reviewerVersion: "validator-v1",
      },
      context: oldContext,
    };
    request.mockImplementation(async (path) => {
      if (path.endsWith("/capabilities"))
        return {
          generationEnabled: false,
          reviewEnabled: true,
          missing: [],
          validatorVersion: "validator-v1",
        };
      if (
        path.endsWith("/briefs?limit=20") ||
        path.endsWith("/prospects?limit=20")
      )
        return { items: [], nextCursor: null };
      if (path.endsWith("/drafts?limit=20"))
        return { items: [draft], nextCursor: null };
      if (path.endsWith("/drafts/draft-1")) return draftLoad;
      if (path.endsWith("/drafts/draft-1/history?limit=30")) return history;
      if (path.endsWith("/jobs/old-context-job"))
        return {
          id: "old-context-job",
          kind: "context_review",
          draftId: null,
          requestId: "old-context-validation",
          state: "succeeded",
        };
      if (path.endsWith("/validations/old-context-validation"))
        return reviewStatus;
      if (path.endsWith("/contexts/context-2"))
        return new Promise((resolve) => {
          resolveContext = resolve;
        });
      if (path.endsWith("/jobs/new-job"))
        return {
          id: "new-job",
          kind: "generation",
          draftId: "draft-1",
          requestId: "new-generation",
          state: "succeeded",
        };
      throw new Error(`Unexpected request ${path}`);
    });
    const view = render(
      <OutboundStudio path="/studio/outbound/draft-1" notify={vi.fn()} />,
    );
    await waitFor(() => expect(resolveContext).toBeDefined());
    scope.query = "jobId=new-job";
    view.rerender(
      <OutboundStudio path="/studio/outbound/draft-1" notify={vi.fn()} />,
    );
    await screen.findByText(/Work status: succeeded/);
    await act(async () => {
      resolveContext(oldContext);
      await Promise.resolve();
    });
    expect(screen.getByText(/Work status: succeeded/)).toBeTruthy();
    expect(
      screen.queryByRole("heading", { name: "Context review · clear" }),
    ).toBeNull();
  });

  it("ignores a job result after the API scope revokes the workspace", async () => {
    scope.query = "jobId=stale-job";
    let resolveJob!: (status: unknown) => void;
    let draftReads = 0;
    const notify = vi.fn();
    request.mockImplementation(async (path) => {
      if (path.endsWith("/capabilities"))
        return {
          generationEnabled: true,
          reviewEnabled: true,
          missing: [],
          validatorVersion: "validator-v1",
        };
      if (
        path.endsWith("/briefs?limit=20") ||
        path.endsWith("/prospects?limit=20")
      )
        return { items: [], nextCursor: null };
      if (path.endsWith("/drafts?limit=20"))
        return { items: [draft], nextCursor: null };
      if (path.endsWith("/drafts/draft-1")) {
        draftReads += 1;
        return draftLoad;
      }
      if (path.endsWith("/drafts/draft-1/history?limit=30")) return history;
      if (path.endsWith("/jobs/stale-job"))
        return new Promise((resolve) => {
          resolveJob = resolve;
        });
      throw new Error(`Unexpected request ${path}`);
    });
    render(<OutboundStudio path="/studio/outbound/draft-1" notify={notify} />);
    await waitFor(() => expect(resolveJob).toBeDefined());
    const quoteButton = screen.getAllByRole("button", {
      name: "Get step quote",
    })[0] as HTMLButtonElement;
    const reviewButton = screen.getAllByRole("button", {
      name: "Review this revision",
    })[0] as HTMLButtonElement;
    expect(quoteButton.disabled).toBe(true);
    expect(reviewButton.disabled).toBe(true);
    quoteButton.disabled = false;
    fireEvent.click(quoteButton);
    reviewButton.disabled = false;
    fireEvent.click(reviewButton);
    await act(async () => {
      await Promise.resolve();
    });
    expect(
      request.mock.calls.some(([path]) =>
        String(path).endsWith("/generation-quotes"),
      ),
    ).toBe(false);
    expect(
      request.mock.calls.some(
        ([path, init]) =>
          String(path).endsWith("/slots/initial/validations") &&
          init?.method === "POST",
      ),
    ).toBe(false);
    scope.current = false;
    await act(async () => {
      resolveJob({
        id: "stale-job",
        kind: "generation",
        draftId: "draft-1",
        requestId: "generation-request-1",
        state: "succeeded",
      });
      await Promise.resolve();
    });
    expect(screen.queryByText(/Work status:/)).toBeNull();
    expect(draftReads).toBe(1);
    expect(notify).not.toHaveBeenCalled();
  });

  it("preserves unsaved text after a version conflict and warns before navigation", async () => {
    request.mockImplementation(async (path, init) => {
      if (path.endsWith("/capabilities"))
        return {
          generationEnabled: false,
          reviewEnabled: false,
          missing: [],
          validatorVersion: "validator-v1",
        };
      if (
        path.endsWith("/briefs?limit=20") ||
        path.endsWith("/prospects?limit=20")
      )
        return { items: [], nextCursor: null };
      if (path.endsWith("/drafts?limit=20"))
        return { items: [draft], nextCursor: null };
      if (path.endsWith("/drafts/draft-1")) return draftLoad;
      if (path.endsWith("/drafts/draft-1/history?limit=30")) return history;
      if (path.endsWith("/slots/initial/revisions") && init?.method === "POST")
        throw Object.assign(new Error("Draft changed. Reload before saving."), {
          status: 409,
        });
      throw new Error(`Unexpected request ${path}`);
    });
    render(<OutboundStudio path="/studio/outbound/draft-1" notify={vi.fn()} />);
    const editor = await screen.findByRole("textbox", {
      name: /Initial message text/,
    });
    fireEvent.change(editor, { target: { value: "My unsaved rewrite" } });
    fireEvent.click(
      screen.getAllByRole("button", { name: "Save revision" })[0],
    );
    await screen.findByRole("alert");
    expect(
      (
        screen.getByRole("textbox", {
          name: /Initial message text/,
        }) as HTMLTextAreaElement
      ).value,
    ).toBe("My unsaved rewrite");
    expect(screen.getByText(/still in this editor/)).toBeTruthy();
    fireEvent.click(
      screen.getByRole("button", {
        name: "Load current saved version and keep my text",
      }),
    );
    await screen.findByText("Current saved revision");
    expect(
      (
        screen.getByRole("textbox", {
          name: /Initial message text/,
        }) as HTMLTextAreaElement
      ).value,
    ).toBe("My unsaved rewrite");
    expect(screen.getAllByText("Hello Jordan").length).toBeGreaterThan(0);
    const confirm = vi.spyOn(window, "confirm").mockReturnValue(false);
    fireEvent.click(
      screen.getByRole("button", { name: "All outbound drafts" }),
    );
    expect(confirm).toHaveBeenCalled();
    expect(push).not.toHaveBeenCalled();
    confirm.mockRestore();
  });

  it("saves one slot without replacing another slot's dirty buffer", async () => {
    let savedLoad = sequenceDraftLoad;
    request.mockImplementation(async (path, init) => {
      if (path.endsWith("/capabilities"))
        return {
          generationEnabled: false,
          reviewEnabled: false,
          missing: [],
          validatorVersion: "validator-v1",
        };
      if (
        path.endsWith("/briefs?limit=20") ||
        path.endsWith("/prospects?limit=20")
      )
        return { items: [], nextCursor: null };
      if (path.endsWith("/drafts?limit=20"))
        return { items: [sequenceDraftLoad.draft], nextCursor: null };
      if (path.endsWith("/drafts/draft-1")) return savedLoad;
      if (path.endsWith("/drafts/draft-1/history?limit=30")) return history;
      if (
        path.endsWith("/slots/initial/revisions") &&
        init?.method === "POST"
      ) {
        const body = JSON.parse(String(init.body)) as { text: string };
        savedLoad = {
          ...sequenceDraftLoad,
          draft: {
            ...sequenceDraftLoad.draft,
            version: 2,
            selected: {
              ...sequenceDraftLoad.draft.selected,
              initial: { ...revision, id: "revision-2", text: body.text },
            },
          },
        };
        return {};
      }
      throw new Error(`Unexpected request ${path}`);
    });
    render(<OutboundStudio path="/studio/outbound/draft-1" notify={vi.fn()} />);
    const initial = await screen.findByRole("textbox", {
      name: /Initial message text/,
    });
    const followUp = screen.getByRole("textbox", {
      name: /Follow up 1 text/,
    });
    fireEvent.change(initial, { target: { value: "Edited initial" } });
    fireEvent.change(followUp, { target: { value: "Unsaved follow-up" } });
    fireEvent.click(
      screen.getAllByRole("button", { name: "Save revision" })[0],
    );
    await screen.findByText("Revision saved.");
    expect((initial as HTMLTextAreaElement).value).toBe("Edited initial");
    expect((followUp as HTMLTextAreaElement).value).toBe("Unsaved follow-up");
  });

  it("keeps newer same-slot typing when a save for the prior text completes", async () => {
    let resolveSave: (() => void) | undefined;
    request.mockImplementation(async (path, init) => {
      if (path.endsWith("/capabilities"))
        return {
          generationEnabled: false,
          reviewEnabled: false,
          missing: [],
          validatorVersion: "validator-v1",
        };
      if (
        path.endsWith("/briefs?limit=20") ||
        path.endsWith("/prospects?limit=20")
      )
        return { items: [], nextCursor: null };
      if (path.endsWith("/drafts?limit=20"))
        return { items: [sequenceDraftLoad.draft], nextCursor: null };
      if (path.endsWith("/drafts/draft-1")) return sequenceDraftLoad;
      if (path.endsWith("/drafts/draft-1/history?limit=30")) return history;
      if (path.endsWith("/slots/initial/revisions") && init?.method === "POST")
        return new Promise((resolve) => {
          resolveSave = () => resolve({});
        });
      throw new Error(`Unexpected request ${path}`);
    });
    render(<OutboundStudio path="/studio/outbound/draft-1" notify={vi.fn()} />);
    const initial = (await screen.findByRole("textbox", {
      name: /Initial message text/,
    })) as HTMLTextAreaElement;
    fireEvent.change(initial, { target: { value: "Submitted copy" } });
    fireEvent.click(
      screen.getAllByRole("button", { name: "Save revision" })[0],
    );
    await vi.waitFor(() => expect(resolveSave).toBeDefined());
    fireEvent.change(initial, { target: { value: "Newer unsaved copy" } });
    resolveSave?.();
    await screen.findByText(/Newer text remains in the editor/);
    expect(initial.value).toBe("Newer unsaved copy");
  });

  it("keeps another slot's dirty text when acceptance reloads the draft", async () => {
    let resolveAcceptance: (() => void) | undefined;
    const identity = {
      workspaceId: "workspace-1",
      draftId: "draft-1",
      slot: "initial" as const,
      textRevisionId: revision.id,
      contextId: "context-1",
      contextReviewVersion: 1,
      precedingRevisionIds: [],
      validatorVersion: "validator-v1",
    };
    const validation = {
      id: "validation-1",
      identity,
      status: "pass" as const,
      findings: [],
      mappings: [],
    };
    request.mockImplementation(async (path, init) => {
      if (path.endsWith("/capabilities"))
        return {
          generationEnabled: false,
          reviewEnabled: true,
          missing: [],
          validatorVersion: "validator-v1",
        };
      if (
        path.endsWith("/briefs?limit=20") ||
        path.endsWith("/prospects?limit=20")
      )
        return { items: [], nextCursor: null };
      if (path.endsWith("/drafts?limit=20"))
        return { items: [sequenceDraftLoad.draft], nextCursor: null };
      if (path.endsWith("/drafts/draft-1"))
        return {
          ...sequenceDraftLoad,
          eligibility: {
            ...sequenceDraftLoad.eligibility,
            initial: { eligible: true, reasons: [] },
          },
        };
      if (path.endsWith("/drafts/draft-1/history?limit=30")) return history;
      if (
        path.endsWith("/slots/initial/validations") &&
        init?.method === "POST"
      )
        return { result: validation };
      if (
        path.endsWith("/slots/initial/acceptances") &&
        init?.method === "POST"
      )
        return new Promise((resolve) => {
          resolveAcceptance = () => resolve({});
        });
      throw new Error(`Unexpected request ${path}`);
    });
    render(<OutboundStudio path="/studio/outbound/draft-1" notify={vi.fn()} />);
    const reviewButtons = await screen.findAllByRole("button", {
      name: "Review this revision",
    });
    fireEvent.click(reviewButtons[0]);
    const acceptButtons = await screen.findAllByRole("button", {
      name: "Accept reviewed revision",
    });
    await waitFor(() =>
      expect(
        acceptButtons.some((button) => !(button as HTMLButtonElement).disabled),
      ).toBe(true),
    );
    const acceptButton = acceptButtons.find(
      (button) => !(button as HTMLButtonElement).disabled,
    );
    if (!acceptButton)
      throw new Error("No enabled acceptance action appeared.");
    fireEvent.click(acceptButton);
    await vi.waitFor(() => expect(resolveAcceptance).toBeDefined());
    fireEvent.change(
      screen.getByRole("textbox", { name: /Follow up 1 text/ }),
      {
        target: { value: "Unsaved follow-up while acceptance is pending" },
      },
    );
    resolveAcceptance?.();
    await screen.findByText("Current revision accepted.");
    expect(
      (
        screen.getByRole("textbox", {
          name: /Follow up 1 text/,
        }) as HTMLTextAreaElement
      ).value,
    ).toBe("Unsaved follow-up while acceptance is pending");
  });

  it("preserves unrelated dirty text when context adoption reloads a draft", async () => {
    let resolveAdoption: (() => void) | undefined;
    const sameProspect = {
      id: "prospect-1",
      version: 1,
      revisionId: "prospect-rev-1",
      snapshot: context.prospectSnapshot,
    };
    request.mockImplementation(async (path, init) => {
      if (path.endsWith("/capabilities"))
        return {
          generationEnabled: false,
          reviewEnabled: true,
          missing: [],
          validatorVersion: "validator-v1",
        };
      if (path.endsWith("/briefs?limit=20"))
        return {
          items: [
            {
              id: "brief-2",
              version: 1,
              revisionId: "brief-rev-2",
              snapshot: { sender: "Alex", offer: "New offer" },
            },
          ],
          nextCursor: null,
        };
      if (path.endsWith("/prospects?limit=20"))
        return { items: [sameProspect], nextCursor: null };
      if (path.endsWith("/drafts?limit=20"))
        return { items: [sequenceDraftLoad.draft], nextCursor: null };
      if (path.endsWith("/drafts/draft-1")) return sequenceDraftLoad;
      if (path.endsWith("/drafts/draft-1/history?limit=30")) return history;
      if (path.endsWith("/prospects/prospect-1")) return sameProspect;
      if (path.endsWith("/contexts") && init?.method === "POST")
        return {
          ...context,
          id: "context-2",
          confirmedReviewVersion: null,
        };
      if (
        path.endsWith("/contexts/context-2/reviews") &&
        init?.method === "POST"
      )
        return { job: { id: "context-review-job" } };
      if (path.endsWith("/jobs/context-review-job"))
        return {
          id: "context-review-job",
          kind: "context_review",
          draftId: null,
          requestId: "validation-2",
          state: "succeeded",
        };
      if (path.endsWith("/validations/validation-2"))
        return {
          id: "validation-2",
          kind: "context_review",
          status: "pass",
          identity: {
            contextId: "context-2",
            digest: "b".repeat(64),
            reviewerVersion: "validator-v1",
          },
          context: {
            ...context,
            id: "context-2",
            confirmedReviewVersion: null,
          },
        };
      if (path.endsWith("/contexts/context-2"))
        return {
          ...context,
          id: "context-2",
          confirmedReviewVersion: null,
        };
      if (
        path.endsWith("/contexts/context-2/confirmations") &&
        init?.method === "POST"
      )
        return {
          ...context,
          id: "context-2",
          confirmedReviewVersion: 1,
        };
      if (path.endsWith("/drafts/draft-1/context") && init?.method === "PATCH")
        return new Promise((resolve) => {
          resolveAdoption = () => resolve({});
        });
      throw new Error(`Unexpected request ${path}`);
    });
    render(<OutboundStudio path="/studio/outbound/draft-1" notify={vi.fn()} />);
    await screen.findByRole("textbox", { name: /Follow up 1 text/ });
    await screen.findByRole("option", { name: "New offer" });
    expect(
      await screen.findAllByRole("option", { name: "Jordan · Example" }),
    ).toHaveLength(1);
    fireEvent.change(screen.getByLabelText("Saved brief"), {
      target: { value: "brief-2" },
    });
    fireEvent.change(screen.getByLabelText("Same prospect"), {
      target: { value: "prospect-1" },
    });
    const captureButton = screen.getByRole("button", {
      name: "Capture and review context update",
    });
    await waitFor(() =>
      expect((captureButton as HTMLButtonElement).disabled).toBe(false),
    );
    fireEvent.click(captureButton);
    const confirmButton = await screen.findByRole("button", {
      name: "Confirm this clear context",
    });
    await waitFor(() =>
      expect((confirmButton as HTMLButtonElement).disabled).toBe(false),
    );
    fireEvent.click(
      screen.getByRole("button", { name: "Confirm this clear context" }),
    );
    await screen.findByText("Context confirmed.");
    expect(replace).toHaveBeenCalledWith(
      "/studio/outbound/draft-1?contextId=context-2&jobId=context-review-job",
      { scroll: false },
    );
    expect(replace).toHaveBeenCalledWith(
      "/studio/outbound/draft-1?contextId=context-2",
      { scroll: false },
    );
    const adoptButton = await screen.findByRole("button", {
      name: "Adopt this confirmed context",
    });
    await waitFor(() =>
      expect((adoptButton as HTMLButtonElement).disabled).toBe(false),
    );
    fireEvent.click(
      screen.getByRole("button", { name: "Adopt this confirmed context" }),
    );
    await waitFor(() =>
      expect(
        request.mock.calls.some(
          ([path, init]) =>
            String(path).endsWith("/drafts/draft-1/context") &&
            init?.method === "PATCH",
        ),
      ).toBe(true),
    );
    await vi.waitFor(() => expect(resolveAdoption).toBeDefined());
    fireEvent.change(
      screen.getByRole("textbox", { name: /Initial message text/ }),
      {
        target: { value: "Typed while adoption was pending" },
      },
    );
    fireEvent.change(
      screen.getByRole("textbox", { name: /Follow up 1 text/ }),
      {
        target: { value: "Local follow-up" },
      },
    );
    resolveAdoption?.();
    await screen.findByText(
      "Confirmed context adopted. Review the current message chain again.",
    );
    expect(
      (
        screen.getByRole("textbox", {
          name: /Initial message text/,
        }) as HTMLTextAreaElement
      ).value,
    ).toBe("Typed while adoption was pending");
    expect(
      (
        screen.getByRole("textbox", {
          name: /Follow up 1 text/,
        }) as HTMLTextAreaElement
      ).value,
    ).toBe("Local follow-up");
  });

  it("uses the draft's fresh default prospect when it is outside the first page", async () => {
    let capturedInput: Record<string, unknown> | undefined;
    const currentProspect = {
      id: "prospect-1",
      version: 3,
      revisionId: "prospect-rev-latest",
      snapshot: {
        ...context.prospectSnapshot,
        company: "Current Example",
      },
    };
    request.mockImplementation(async (path, init) => {
      if (path.endsWith("/capabilities"))
        return {
          generationEnabled: false,
          reviewEnabled: true,
          missing: [],
          validatorVersion: "validator-v1",
        };
      if (path.endsWith("/briefs?limit=20"))
        return {
          items: [
            {
              id: "brief-2",
              version: 2,
              revisionId: "brief-rev-2",
              snapshot: { sender: "Alex", offer: "Updated offer" },
            },
          ],
          nextCursor: null,
        };
      if (path.endsWith("/prospects?limit=20"))
        return { items: [], nextCursor: null };
      if (path.endsWith("/drafts?limit=20"))
        return { items: [sequenceDraftLoad.draft], nextCursor: null };
      if (path.endsWith("/drafts/draft-1")) return sequenceDraftLoad;
      if (path.endsWith("/drafts/draft-1/history?limit=30")) return history;
      if (path.endsWith("/prospects/prospect-1")) return currentProspect;
      if (path.endsWith("/contexts") && init?.method === "POST") {
        capturedInput = JSON.parse(String(init.body));
        return {
          ...context,
          id: "context-2",
          status: "blocked",
          confirmedReviewVersion: null,
        };
      }
      throw new Error(`Unexpected request ${path}`);
    });
    render(<OutboundStudio path="/studio/outbound/draft-1" notify={vi.fn()} />);
    await screen.findByRole("textbox", { name: /Follow up 1 text/ });
    expect(
      (screen.getByLabelText("Same prospect") as HTMLSelectElement).value,
    ).toBe("prospect-1");
    fireEvent.change(screen.getByLabelText("Saved brief"), {
      target: { value: "brief-2" },
    });
    const captureButton = screen.getByRole("button", {
      name: "Capture and review context update",
    });
    await waitFor(() =>
      expect((captureButton as HTMLButtonElement).disabled).toBe(false),
    );
    fireEvent.click(captureButton);

    await waitFor(() => expect(capturedInput).toBeDefined());
    expect(
      request.mock.calls.some(([path]) =>
        String(path).endsWith("/prospects/prospect-1"),
      ),
    ).toBe(true);
    expect(capturedInput).toMatchObject({
      briefRevisionId: "brief-rev-2",
      prospectRevisionId: "prospect-rev-latest",
    });
    expect(
      screen.queryByText(
        "Choose a saved brief and prospect for the new context.",
      ),
    ).toBeNull();
  });

  it("omits blank optional fact fields when saving a new prospect", async () => {
    let savedSnapshot: Record<string, unknown> | undefined;
    request.mockImplementation(async (path, init) => {
      if (path.endsWith("/capabilities"))
        return {
          generationEnabled: false,
          reviewEnabled: false,
          missing: [],
          validatorVersion: "validator-v1",
        };
      if (
        path.endsWith("/briefs?limit=20") ||
        path.endsWith("/prospects?limit=20")
      )
        return { items: [], nextCursor: null };
      if (path.endsWith("/drafts?limit=20"))
        return { items: [], nextCursor: null };
      if (path.endsWith("/prospects") && init?.method === "POST") {
        savedSnapshot = (
          JSON.parse(String(init.body)) as { snapshot: Record<string, unknown> }
        ).snapshot;
        return {
          id: "prospect-new",
          version: 1,
          revisionId: "prospect-rev-new",
          snapshot: savedSnapshot,
        };
      }
      throw new Error(`Unexpected request ${path}`);
    });
    render(<OutboundStudio path="/studio/outbound" notify={vi.fn()} />);
    const saveProspectButton = await screen.findByRole("button", {
      name: "Save prospect",
    });
    await waitFor(() =>
      expect((saveProspectButton as HTMLButtonElement).disabled).toBe(false),
    );
    fireEvent.change(screen.getByLabelText("Name"), {
      target: { value: "Jordan Lee" },
    });
    fireEvent.change(screen.getByLabelText("Role"), {
      target: { value: "Engineer" },
    });
    fireEvent.change(screen.getByLabelText("Company"), {
      target: { value: "Example" },
    });
    fireEvent.click(screen.getAllByRole("button", { name: "Add fact" })[1]);
    fireEvent.change(screen.getByLabelText("Fact 1 subject"), {
      target: { value: "Jordan" },
    });
    fireEvent.change(screen.getByLabelText("Fact 1 statement"), {
      target: { value: "Leads the engineering team." },
    });
    fireEvent.click(screen.getByRole("button", { name: "Save prospect" }));
    await screen.findByText("Prospect saved.");
    expect(savedSnapshot).toBeDefined();
    expect(savedSnapshot).not.toHaveProperty("profileUrl");
    const facts = savedSnapshot?.facts as Array<Record<string, unknown>>;
    expect(facts[0]).not.toHaveProperty("attribute");
    expect(facts[0]).toMatchObject({
      subject: "Jordan",
      text: "Leads the engineering team.",
    });
  });

  it("omits profileUrl when clearing a saved prospect's optional link", async () => {
    const savedProspect = {
      id: "prospect-saved",
      version: 3,
      revisionId: "prospect-rev-3",
      snapshot: {
        name: "Jordan Lee",
        role: "Engineer",
        company: "Example",
        profileUrl: "https://example.test/jordan",
        facts: [],
      },
    };
    let savedSnapshot: Record<string, unknown> | undefined;
    request.mockImplementation(async (path, init) => {
      if (path.endsWith("/capabilities"))
        return {
          generationEnabled: false,
          reviewEnabled: false,
          missing: [],
          validatorVersion: "validator-v1",
        };
      if (path.endsWith("/briefs?limit=20"))
        return { items: [], nextCursor: null };
      if (path.endsWith("/prospects?limit=20"))
        return { items: [savedProspect], nextCursor: null };
      if (path.endsWith("/drafts?limit=20"))
        return { items: [], nextCursor: null };
      if (
        path.endsWith("/prospects/prospect-saved") &&
        init?.method === "PATCH"
      ) {
        savedSnapshot = (
          JSON.parse(String(init.body)) as { snapshot: Record<string, unknown> }
        ).snapshot;
        return { ...savedProspect, version: 4, snapshot: savedSnapshot };
      }
      throw new Error(`Unexpected request ${path}`);
    });
    render(<OutboundStudio path="/studio/outbound" notify={vi.fn()} />);
    await screen.findByRole("option", { name: /Jordan Lee/ });
    fireEvent.change(screen.getByLabelText("Load saved prospect"), {
      target: { value: savedProspect.id },
    });
    fireEvent.change(screen.getByLabelText("Profile link (optional)"), {
      target: { value: "" },
    });
    const saveRevisionButton = screen.getByRole("button", {
      name: "Save prospect revision",
    });
    await waitFor(() =>
      expect((saveRevisionButton as HTMLButtonElement).disabled).toBe(false),
    );
    fireEvent.click(saveRevisionButton);
    await screen.findByText("Prospect saved.");
    expect(savedSnapshot).not.toHaveProperty("profileUrl");
  });
});

describe("first advisory acceptance", () => {
  it("uses local acknowledgements without requiring an already persisted acceptance", async () => {
    let accepted = false;
    const identity = {
      workspaceId: "workspace-1",
      draftId: "draft-1",
      slot: "initial",
      textRevisionId: revision.id,
      contextId: "context-1",
      contextReviewVersion: 1,
      precedingRevisionIds: [],
      validatorVersion: "validator-v1",
    };
    const validation = {
      id: "validation-1",
      identity,
      status: "pass",
      findings: [
        {
          id: "sparse",
          code: "SPARSE",
          severity: "advisory",
          message: "Limited recipient context.",
        },
      ],
      mappings: [],
    };
    request.mockImplementation(async (path, init) => {
      if (path.endsWith("/capabilities"))
        return {
          generationEnabled: false,
          reviewEnabled: true,
          missing: [],
          validatorVersion: "validator-v1",
        };
      if (
        path.endsWith("/briefs?limit=20") ||
        path.endsWith("/prospects?limit=20")
      )
        return { items: [], nextCursor: null };
      if (path.endsWith("/drafts?limit=20"))
        return { items: [draft], nextCursor: null };
      if (path.endsWith("/drafts/draft-1/history?limit=30")) return history;
      if (path.endsWith("/drafts/draft-1"))
        return {
          ...draftLoad,
          draft: {
            ...draft,
            acceptances: accepted
              ? {
                  initial: {
                    id: "acceptance-1",
                    identity,
                    validationId: "validation-1",
                    acknowledgedWarningIds: ["sparse"],
                  },
                }
              : {},
          },
          eligibility: {
            initial: {
              eligible: true,
              canAcceptWithAcknowledgements: true,
              reasons: [],
            },
          },
        };
      if (
        path.endsWith("/slots/initial/validations") &&
        init?.method === "POST"
      )
        return { jobId: "job-1", validationId: "validation-1", cycle: 1 };
      if (path.endsWith("/jobs/job-1"))
        return {
          id: "job-1",
          kind: "validation",
          draftId: "draft-1",
          requestId: "validation-1",
          state: "succeeded",
        };
      if (path.endsWith("/validations/validation-1"))
        return {
          id: "validation-1",
          kind: "validation",
          status: "pass",
          identity,
          result: validation,
        };
      if (path.endsWith("/slots/initial/acceptances")) {
        accepted = true;
        return draft;
      }
      throw new Error(`Unexpected request ${path}`);
    });
    render(<OutboundStudio path="/studio/outbound/draft-1" notify={vi.fn()} />);
    fireEvent.click(
      (
        await screen.findAllByRole("button", { name: "Review this revision" })
      )[0],
    );
    const warning = await screen.findByRole("checkbox", {
      name: "I acknowledge: Limited recipient context.",
    });
    expect(
      screen.getByText("Review passed. Accept this revision before exporting."),
    ).toBeTruthy();
    const accept = screen.getAllByRole("button", {
      name: "Accept reviewed revision",
    })[0] as HTMLButtonElement;
    expect(accept.disabled).toBe(true);
    fireEvent.click(warning);
    expect(accept.disabled).toBe(false);
    fireEvent.click(accept);
    await waitFor(() =>
      expect(
        request.mock.calls.some(
          ([path, init]) =>
            path.endsWith("/slots/initial/acceptances") &&
            JSON.parse(String(init?.body)).acknowledgedWarningIds.includes(
              "sparse",
            ) &&
            JSON.parse(String(init?.body)).validationId === "validation-1",
        ),
      ).toBe(true),
    );
    expect(await screen.findByText("Eligible for export.")).toBeTruthy();
  });
});
