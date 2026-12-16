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
import { PaidAdvertisingSettings } from "./paid-advertising-settings";

type TestWorkspace = {
  actor: { id: string };
  generation: number;
  selectedWorkspace: { id: string; role: string };
  status: "ready";
  current(): TestWorkspace;
  clear: ReturnType<typeof vi.fn>;
  refresh: ReturnType<typeof vi.fn>;
};
const context = vi.hoisted(() => ({
  workspace: null as unknown as TestWorkspace,
  auth: { isLoaded: true, isSignedIn: true, sessionId: "session-a" },
  fetch: vi.fn(),
}));
vi.mock("@/components/providers/workspace-provider", () => ({
  useWorkspace: () => context.workspace,
}));
vi.mock("@clerk/nextjs", () => ({ useAuth: () => context.auth }));
const campaignId = "44444444-4444-4444-8444-444444444444";
const secondCampaignId = "aaaaaaaa-4444-4444-8444-444444444444";
const oldAccount = {
  id: "55555555-5555-4555-8555-555555555555",
  connectionId: "66666666-6666-4666-8666-666666666666",
  name: "Old account",
  currency: "USD",
  timezone: "UTC",
  state: "disconnected",
  revision: 2,
  verifiedAt: "2026-01-01T00:00:00.000Z",
};
const newAccount = {
  id: "77777777-7777-4777-8777-777777777777",
  connectionId: "88888888-8888-4888-8888-888888888888",
  name: "New account",
  currency: "EUR",
  timezone: "Europe/Paris",
  state: "connected",
  revision: 1,
  verifiedAt: "2026-10-01T00:00:00.000Z",
};
let includeAdDrafts = false;
let adSaveFailure = false;
let holdAdSave = false;
let holdCampaignList = false;
let holdCampaignCreate = false;
let releaseCampaignCreate: ((response: Response) => void) | undefined;
let holdAdSetSave = false;
let releaseAdSetSave: ((response: Response) => void) | undefined;
let releaseCampaignList: ((response: Response) => void) | undefined;
let releaseAdSave: ((response: Response) => void) | undefined;
let accountId = oldAccount.id;
let revision = 6;
const campaign = (id = campaignId) => ({
  id,
  name: id === campaignId ? "Draft" : "Draft B",
  objective: null,
  lifecycle: "draft",
  revision,
  accountId,
  amountMinor: id === campaignId ? "2500" : null,
  currency: id === campaignId ? "USD" : null,
  activationState: "unavailable",
  adSets: includeAdDrafts
    ? [
        {
          id: "bbbbbbbb-4444-4444-8444-bbbbbbbbbbbb",
          name: "Saved ad set",
          targeting: {},
          placements: {},
          ads: [],
          archivedAt: null,
        },
      ]
    : [],
  startsAt: null,
  endsAt: null,
  displayTimezone: "UTC",
  budgetMode: "daily",
  account:
    accountId === oldAccount.id
      ? {
          id: oldAccount.id,
          name: oldAccount.name,
          currency: oldAccount.currency,
          minorUnitExponent: 2,
          providerTimezone: "UTC",
          state: "disconnected",
        }
      : {
          id: newAccount.id,
          name: newAccount.name,
          currency: newAccount.currency,
          minorUnitExponent: 2,
          providerTimezone: newAccount.timezone,
          state: "connected",
        },
});
function envelope(data: unknown) {
  return new Response(JSON.stringify({ data, meta: { requestId: "test" } }), {
    headers: { "content-type": "application/json" },
  });
}
function apiError(
  code: string,
  message: string,
  status: number,
  fields?: Record<string, string>,
) {
  return new Response(
    JSON.stringify({
      error: {
        code,
        message,
        requestId: "test-error",
        ...(fields ? { fields } : {}),
      },
    }),
    { status, headers: { "content-type": "application/json" } },
  );
}
function page(items: unknown[]) {
  return { items, nextCursor: null, configuration: "configured" };
}
let failureMode: "none" | "validation" | "unresolved" = "none";
function installFetch() {
  context.fetch.mockImplementation(
    async (input: RequestInfo | URL, init: RequestInit = {}) => {
      const url = new URL(String(input), window.location.origin);
      let data: unknown = {};
      if (url.pathname.endsWith("/campaigns") && init.method === "POST") {
        if (holdCampaignCreate)
          return new Promise<Response>((resolve) => {
            releaseCampaignCreate = resolve;
          });
        return envelope(campaign());
      }
      if (url.pathname.endsWith("/campaigns") && holdCampaignList)
        return new Promise<Response>((resolve) => {
          releaseCampaignList = resolve;
        });
      if (url.pathname.endsWith("/campaigns"))
        data = [
          {
            id: campaignId,
            name: "Draft",
            lifecycle: "draft",
            revision,
            accountId,
            amountMinor: "2500",
            currency: "USD",
            objective: null,
            activationState: "unavailable",
          },
          {
            id: secondCampaignId,
            name: "Draft B",
            lifecycle: "draft",
            revision: 3,
            accountId: oldAccount.id,
            amountMinor: null,
            currency: null,
            objective: null,
            activationState: "unavailable",
          },
        ];
      else if (url.pathname.endsWith("/creative-assets"))
        data = includeAdDrafts
          ? [
              {
                id: "cccccccc-4444-4444-8444-cccccccccccc",
                version: "1",
                mimeType: "image/png",
                bytes: 100,
                width: 2,
                height: 2,
              },
            ]
          : [];
      else if (
        url.pathname.endsWith("/ad-sets") &&
        init.method === "POST" &&
        holdAdSetSave
      )
        return new Promise<Response>((resolve) => {
          releaseAdSetSave = resolve;
        });
      else if (url.pathname.endsWith("/ads") && init.method === "POST") {
        if (holdAdSave)
          return await new Promise<Response>((resolve) => {
            releaseAdSave = resolve;
          });
        if (adSaveFailure)
          return apiError(
            "VALIDATION_ERROR",
            "Ad copy requires correction.",
            422,
          );
        return envelope({ id: "dddddddd-4444-4444-8444-dddddddddddd" });
      } else if (url.pathname.endsWith("/connections/meta/pending"))
        data = page([]);
      else if (url.pathname.endsWith("/connections/meta"))
        data = page(
          url.searchParams.get("kind") === "accounts"
            ? [oldAccount, newAccount]
            : [
                {
                  id: "66666666-6666-4666-8666-666666666666",
                  state: "disconnected",
                  revision: 1,
                  verifiedAt: null,
                  readiness: "not_connected",
                  reason: null,
                  accountCount: 1,
                },
                {
                  id: "88888888-8888-4888-8888-888888888888",
                  state: "connected",
                  revision: 2,
                  verifiedAt: "2026-10-01T00:00:00Z",
                  readiness: "credential_ready",
                  reason: null,
                  accountCount: 1,
                },
              ],
        );
      else if (
        (url.pathname.endsWith(`/campaigns/${campaignId}`) ||
          url.pathname.endsWith(`/campaigns/${secondCampaignId}`)) &&
        init.method === "PUT"
      ) {
        if (failureMode === "validation")
          return apiError(
            "VALIDATION_ERROR",
            "Account currency requires explicit budget acknowledgement.",
            417,
            { acknowledgeBudgetClear: "Confirmation is required." },
          );
        if (failureMode === "unresolved")
          return apiError("INTERNAL_ERROR", "Update result unavailable.", 500);
        const body = JSON.parse(String(init.body));
        accountId = body.campaign.accountId;
        revision++;
        data = {
          ...campaign(
            url.pathname.endsWith(secondCampaignId)
              ? secondCampaignId
              : campaignId,
          ),
          revision,
        };
      } else if (
        url.pathname.endsWith(`/campaigns/${campaignId}`) &&
        failureMode === "unresolved"
      )
        return apiError(
          "INTERNAL_ERROR",
          "Campaign detail reload failed.",
          500,
        );
      else if (
        url.pathname.endsWith(`/campaigns/${campaignId}`) ||
        url.pathname.endsWith(`/campaigns/${secondCampaignId}`)
      )
        data = campaign(
          url.pathname.endsWith(secondCampaignId)
            ? secondCampaignId
            : campaignId,
        );
      return envelope(data);
    },
  );
  vi.stubGlobal("fetch", context.fetch);
}

beforeEach(() => {
  includeAdDrafts = false;
  adSaveFailure = false;
  holdAdSave = false;
  releaseAdSave = undefined;
  holdCampaignList = false;
  releaseCampaignList = undefined;
  holdCampaignCreate = false;
  releaseCampaignCreate = undefined;
  holdAdSetSave = false;
  releaseAdSetSave = undefined;
  accountId = oldAccount.id;
  revision = 6;
  failureMode = "none";
  context.workspace = {
    actor: { id: "aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa" },
    generation: 1,
    selectedWorkspace: {
      id: "aaaaaaaa-1111-4111-8111-aaaaaaaaaaaa",
      role: "owner",
    },
    status: "ready",
    current() {
      return context.workspace;
    },
    clear: vi.fn(),
    refresh: vi.fn(),
  };
  context.auth = { isLoaded: true, isSignedIn: true, sessionId: "session-a" };
  context.fetch.mockReset();
});
afterEach(() => {
  cleanup();
  vi.unstubAllGlobals();
});

describe("PaidAdvertisingSettings account attachment", () => {
  it("uses the existing revisioned campaign PUT and requires explicit budget-clear acknowledgement", async () => {
    installFetch();
    render(<PaidAdvertisingSettings />);
    const campaignSelect = await screen.findByLabelText("Open campaign draft");
    fireEvent.change(campaignSelect, { target: { value: campaignId } });
    const accountSelect = await screen.findByLabelText("Saved Meta account");
    expect(
      await screen.findByText(/Revision 6 · ad account attached/),
    ).toBeTruthy();
    await waitFor(() =>
      expect(
        (accountSelect as HTMLSelectElement).options.length,
      ).toBeGreaterThan(2),
    );
    fireEvent.change(accountSelect, { target: { value: newAccount.id } });
    const save = screen.getByRole("button", {
      name: "Save account attachment",
    }) as HTMLButtonElement;
    expect(save.disabled).toBe(true);
    fireEvent.click(
      screen.getByLabelText(
        /I understand this account or currency change clears the saved budget/,
      ),
    );
    fireEvent.click(save);
    await waitFor(() =>
      expect(
        context.fetch.mock.calls.some(
          ([url, init]) =>
            String(url).endsWith(`/campaigns/${campaignId}`) &&
            init?.method === "PUT" &&
            JSON.parse(String(init.body)).expectedRevision === 6 &&
            JSON.stringify(JSON.parse(String(init.body)).campaign) ===
              JSON.stringify({
                accountId: newAccount.id,
                acknowledgeBudgetClear: true,
              }),
        ),
      ).toBe(true),
    );
    await waitFor(() =>
      expect(screen.getByText(/Attached account: New account/)).toBeTruthy(),
    );
  });

  it("preserves the selected account after the real shared validation error envelope", async () => {
    failureMode = "validation";
    installFetch();
    render(<PaidAdvertisingSettings />);
    fireEvent.change(await screen.findByLabelText("Open campaign draft"), {
      target: { value: campaignId },
    });
    const accountSelect = await screen.findByLabelText("Saved Meta account");
    await waitFor(() =>
      expect(
        (accountSelect as HTMLSelectElement).options.length,
      ).toBeGreaterThan(2),
    );
    fireEvent.change(accountSelect, { target: { value: newAccount.id } });
    fireEvent.click(
      screen.getByLabelText(
        /I understand this account or currency change clears the saved budget/,
      ),
    );
    fireEvent.click(
      screen.getByRole("button", { name: "Save account attachment" }),
    );
    expect(
      await screen.findByText(
        /Account currency requires explicit budget acknowledgement/,
      ),
    ).toBeTruthy();
    expect(
      (screen.getByLabelText("Saved Meta account") as HTMLSelectElement).value,
    ).toBe(newAccount.id);
    expect(
      context.fetch.mock.calls.some(
        ([url, init]) =>
          String(url).endsWith(`/campaigns/${campaignId}`) &&
          init?.method === "PUT" &&
          init?.body &&
          JSON.parse(String(init.body)).expectedRevision === 6,
      ),
    ).toBe(true);
  });

  it("blocks a second save until authoritative detail reload succeeds after an uncertain result", async () => {
    failureMode = "none";
    installFetch();
    render(<PaidAdvertisingSettings />);
    fireEvent.change(await screen.findByLabelText("Open campaign draft"), {
      target: { value: campaignId },
    });
    const accountSelect = await screen.findByLabelText("Saved Meta account");
    await waitFor(() =>
      expect(
        (accountSelect as HTMLSelectElement).options.length,
      ).toBeGreaterThan(2),
    );
    expect(
      await screen.findByText(/Revision 6 · ad account attached/),
    ).toBeTruthy();
    failureMode = "unresolved";
    fireEvent.change(accountSelect, { target: { value: newAccount.id } });
    fireEvent.click(
      screen.getByLabelText(
        /I understand this account or currency change clears the saved budget/,
      ),
    );
    fireEvent.click(
      screen.getByRole("button", { name: "Save account attachment" }),
    );
    expect(
      await screen.findByText(
        /another save is blocked until you reload campaign details/,
      ),
    ).toBeTruthy();
    expect(
      (
        screen.getByRole("button", {
          name: "Save account attachment",
        }) as HTMLButtonElement
      ).disabled,
    ).toBe(true);
    const campaignSelect = screen.getByLabelText(
      "Open campaign draft",
    ) as HTMLSelectElement;
    fireEvent.change(campaignSelect, { target: { value: secondCampaignId } });
    await waitFor(() =>
      expect(
        (screen.getByLabelText("Campaign name") as HTMLInputElement).value,
      ).toBe("Draft B"),
    );
    expect(
      screen.queryByText(
        /another save is blocked until you reload campaign details/,
      ),
    ).toBeNull();
    const secondAccountSelect = screen.getByLabelText(
      "Saved Meta account",
    ) as HTMLSelectElement;
    fireEvent.change(secondAccountSelect, { target: { value: newAccount.id } });
    expect(
      (
        screen.getByRole("button", {
          name: "Save account attachment",
        }) as HTMLButtonElement
      ).disabled,
    ).toBe(false);
    failureMode = "none";
    fireEvent.change(campaignSelect, { target: { value: campaignId } });
    expect(await screen.findByRole("alert")).toBeTruthy();
    const reloadButton = screen.getByRole("button", {
      name: "Reload campaign details",
    }) as HTMLButtonElement;
    await waitFor(() => expect(reloadButton.disabled).toBe(false));
    fireEvent.click(reloadButton);
    await waitFor(() =>
      expect(screen.getByText(/Current campaign state reloaded/)).toBeTruthy(),
    );
    expect(
      (
        screen.getByRole("button", {
          name: "Save account attachment",
        }) as HTMLButtonElement
      ).disabled,
    ).toBe(true);
  });
});

async function openAdDraft(id = campaignId) {
  fireEvent.change(await screen.findByLabelText("Open campaign draft"), {
    target: { value: id },
  });
  await screen.findByLabelText("Copy");
}
function enterPrivateAdDraft(prefix = "Workspace A") {
  for (const [label, value] of [
    ["New ad set", `${prefix} ad set`],
    ["Country code", "AU"],
    ["New ad", `${prefix} ad`],
    ["Copy", `${prefix} private copy`],
    ["Destination URL", "https://workspace-a.example/private"],
  ])
    fireEvent.change(screen.getByLabelText(label), { target: { value } });
}
function expectEmptyAdDraft() {
  for (const label of ["New ad set", "New ad", "Copy", "Destination URL"])
    expect((screen.getByLabelText(label) as HTMLInputElement).value).toBe("");
  expect(
    (screen.getByLabelText("Country code") as HTMLInputElement).value,
  ).toBe("US");
  expect(
    (screen.getByLabelText("Ready image") as HTMLSelectElement).value,
  ).toBe("");
}
it.each(["workspace", "session", "campaign"] as const)(
  "does not carry local hierarchy draft content across a %s change",
  async (change) => {
    includeAdDrafts = true;
    installFetch();
    const view = render(<PaidAdvertisingSettings />);
    await openAdDraft();
    enterPrivateAdDraft();
    const before = context.fetch.mock.calls.length;
    if (change === "workspace")
      context.workspace = {
        ...context.workspace,
        generation: 2,
        selectedWorkspace: {
          ...context.workspace.selectedWorkspace,
          id: "bbbbbbbb-1111-4111-8111-bbbbbbbbbbbb",
        },
      };
    if (change === "session")
      context.auth = { ...context.auth, sessionId: "session-b" };
    if (change !== "campaign") view.rerender(<PaidAdvertisingSettings />);
    await openAdDraft(change === "session" ? campaignId : secondCampaignId);
    await waitFor(expectEmptyAdDraft);
    expect(
      context.fetch.mock.calls
        .slice(before)
        .every(([, init]) => !init?.method || init.method === "GET"),
    ).toBe(true);
  },
);
it("retains local ad fields after same-scope validation and rerender", async () => {
  includeAdDrafts = true;
  adSaveFailure = true;
  installFetch();
  const view = render(<PaidAdvertisingSettings />);
  await openAdDraft();
  enterPrivateAdDraft();
  fireEvent.change(screen.getByLabelText("Ready image"), {
    target: { value: "cccccccc-4444-4444-8444-cccccccccccc" },
  });
  fireEvent.click(screen.getByRole("button", { name: "Save ad draft" }));
  await screen.findByText("Ad copy requires correction.");
  view.rerender(<PaidAdvertisingSettings />);
  expect((screen.getByLabelText("Copy") as HTMLTextAreaElement).value).toBe(
    "Workspace A private copy",
  );
  expect((screen.getByLabelText("New ad") as HTMLInputElement).value).toBe(
    "Workspace A ad",
  );
  expect((screen.getByLabelText("New ad set") as HTMLInputElement).value).toBe(
    "Workspace A ad set",
  );
});

it.each(["success", "error"] as const)(
  "does not clear a new campaign's local ad draft when an earlier campaign save returns %s",
  async (outcome) => {
    includeAdDrafts = true;
    holdAdSave = true;
    installFetch();
    render(<PaidAdvertisingSettings />);
    await openAdDraft();
    enterPrivateAdDraft();
    fireEvent.change(screen.getByLabelText("Ready image"), {
      target: { value: "cccccccc-4444-4444-8444-cccccccccccc" },
    });
    fireEvent.click(screen.getByRole("button", { name: "Save ad draft" }));
    await waitFor(() => expect(releaseAdSave).toBeDefined());
    await openAdDraft(secondCampaignId);
    enterPrivateAdDraft("Campaign B");
    holdAdSave = false;
    await act(async () =>
      releaseAdSave?.(
        outcome === "success"
          ? envelope({ id: "dddddddd-4444-4444-8444-dddddddddddd" })
          : apiError("INTERNAL_ERROR", "Old campaign save failed.", 500),
      ),
    );
    await waitFor(() =>
      expect((screen.getByLabelText("Copy") as HTMLTextAreaElement).value).toBe(
        "Campaign B private copy",
      ),
    );
    expect((screen.getByLabelText("New ad") as HTMLInputElement).value).toBe(
      "Campaign B ad",
    );
    expect(
      screen.queryByText(/Ad and ready image saved to the offline draft/),
    ).toBeNull();
    expect(screen.queryByText("Old campaign save failed.")).toBeNull();
  },
);

async function startCampaignCreate() {
  includeAdDrafts = true;
  installFetch();
  render(<PaidAdvertisingSettings />);
  await screen.findByLabelText("Open campaign draft");
  fireEvent.change(screen.getByLabelText("New campaign draft"), {
    target: { value: "New campaign" },
  });
  fireEvent.click(screen.getByRole("button", { name: "Create offline draft" }));
}

it("opens a newly created campaign after loading its refreshed list", async () => {
  await startCampaignCreate();
  await screen.findByLabelText("Copy");
  expect(
    (screen.getByLabelText("Open campaign draft") as HTMLSelectElement).value,
  ).toBe(campaignId);
});

it.each(["create", "list"] as const)(
  "preserves the selected draft across a delayed campaign %s response",
  async (stage) => {
    holdCampaignCreate = true;
    await startCampaignCreate();
    await waitFor(() => expect(releaseCampaignCreate).toBeDefined());
    holdCampaignCreate = false;
    if (stage === "list") {
      holdCampaignList = true;
      await act(async () => releaseCampaignCreate?.(envelope(campaign())));
      await waitFor(() => expect(releaseCampaignList).toBeDefined());
    }
    await openAdDraft(secondCampaignId);
    enterPrivateAdDraft("Newer");
    await act(async () => {
      if (stage === "create") releaseCampaignCreate?.(envelope(campaign()));
      else
        releaseCampaignList?.(
          apiError("INTERNAL_ERROR", "Old list failed.", 500),
        );
    });
    await waitFor(() =>
      expect(screen.queryByText("Loading drafts…")).toBeNull(),
    );
    expect(screen.queryByText("Old list failed.")).toBeNull();
    expect(
      (screen.getByLabelText("Open campaign draft") as HTMLSelectElement).value,
    ).toBe(secondCampaignId);
    expect((screen.getByLabelText("Copy") as HTMLTextAreaElement).value).toBe(
      "Newer private copy",
    );
    if (stage === "create") {
      fireEvent.click(
        screen.getByRole("button", { name: "Retry original draft" }),
      );
      await waitFor(() =>
        expect(screen.queryByText("Retry original draft")).toBeNull(),
      );
      const requests = context.fetch.mock.calls.filter(
        ([input, init]) =>
          String(input).endsWith("/campaigns") && init?.method === "POST",
      );
      expect(requests).toHaveLength(2);
      const keys = requests.map(([, init]) =>
        new Headers(init.headers).get("Idempotency-Key"),
      );
      expect(keys[0]).toBeTruthy();
      expect(keys[1]).toBe(keys[0]);
      expect((screen.getByLabelText("Copy") as HTMLTextAreaElement).value).toBe(
        "Newer private copy",
      );
    }
  },
);

it.each([500, 403])(
  "handles a %s on a current background list read after saving",
  async (status) => {
    includeAdDrafts = true;
    holdAdSave = true;
    installFetch();
    render(<PaidAdvertisingSettings />);
    await openAdDraft();
    enterPrivateAdDraft();
    fireEvent.change(screen.getByLabelText("Ready image"), {
      target: { value: "cccccccc-4444-4444-8444-cccccccccccc" },
    });
    fireEvent.click(screen.getByRole("button", { name: "Save ad draft" }));
    await waitFor(() => expect(releaseAdSave).toBeDefined());
    fireEvent.change(screen.getByLabelText("Copy"), {
      target: { value: "Second copy" },
    });
    holdCampaignList = true;
    await act(async () =>
      releaseAdSave?.(envelope({ id: "dddddddd-4444-4444-8444-dddddddddddd" })),
    );
    await waitFor(() => expect(releaseCampaignList).toBeDefined());
    await act(async () =>
      releaseCampaignList?.(
        apiError(
          status === 403 ? "FORBIDDEN" : "INTERNAL_ERROR",
          "List unavailable.",
          status,
        ),
      ),
    );
    await screen.findByText("List unavailable.");
    if (status === 403) {
      expect(screen.queryByLabelText("Copy")).toBeNull();
      expect(screen.queryByLabelText("Open campaign draft")).toBeNull();
    } else {
      expect((screen.getByLabelText("Copy") as HTMLTextAreaElement).value).toBe(
        "Second copy",
      );
      expect(
        (screen.getByLabelText("Open campaign draft") as HTMLSelectElement)
          .value,
      ).toBe(campaignId);
    }
  },
);

it.each(["success", "error", "round trip"] as const)(
  "keeps later drafts visible when a prior save's list reload finishes with %s",
  async (outcome) => {
    includeAdDrafts = true;
    installFetch();
    render(<PaidAdvertisingSettings />);
    await openAdDraft();
    enterPrivateAdDraft();
    fireEvent.change(screen.getByLabelText("Ready image"), {
      target: { value: "cccccccc-4444-4444-8444-cccccccccccc" },
    });
    holdCampaignList = true;
    fireEvent.click(screen.getByRole("button", { name: "Save ad draft" }));
    await waitFor(() => expect(releaseCampaignList).toBeDefined());
    await openAdDraft(secondCampaignId);
    if (outcome === "round trip") await openAdDraft();
    enterPrivateAdDraft("Newer");
    await act(async () =>
      releaseCampaignList?.(
        outcome === "success"
          ? envelope([])
          : apiError("INTERNAL_ERROR", "Old list failed.", 500),
      ),
    );
    await waitFor(() =>
      expect(screen.queryByText("Loading drafts…")).toBeNull(),
    );
    expect(screen.queryByText("Old list failed.")).toBeNull();
    expect(
      (screen.getByLabelText("Open campaign draft") as HTMLSelectElement).value,
    ).toBe(outcome === "round trip" ? campaignId : secondCampaignId);
    expect((screen.getByLabelText("Copy") as HTMLTextAreaElement).value).toBe(
      "Newer private copy",
    );
  },
);

it("clears the submitted ad after success when there are no later edits", async () => {
  includeAdDrafts = true;
  installFetch();
  render(<PaidAdvertisingSettings />);
  await openAdDraft();
  enterPrivateAdDraft();
  fireEvent.change(screen.getByLabelText("Ready image"), {
    target: { value: "cccccccc-4444-4444-8444-cccccccccccc" },
  });
  fireEvent.click(screen.getByRole("button", { name: "Save ad draft" }));
  await waitFor(() =>
    expect((screen.getByLabelText("Copy") as HTMLTextAreaElement).value).toBe(
      "",
    ),
  );
  for (const label of ["New ad", "Ready image", "Destination URL"])
    expect((screen.getByLabelText(label) as HTMLInputElement).value).toBe("");
  expect((screen.getByLabelText("New ad set") as HTMLInputElement).value).toBe(
    "Workspace A ad set",
  );
});

it("keeps the next ad set name when an earlier addition finishes", async () => {
  includeAdDrafts = true;
  holdAdSetSave = true;
  installFetch();
  render(<PaidAdvertisingSettings />);
  await openAdDraft();
  enterPrivateAdDraft();
  fireEvent.click(screen.getByRole("button", { name: "Add ad set" }));
  await waitFor(() => expect(releaseAdSetSave).toBeDefined());
  fireEvent.change(screen.getByLabelText("New ad set"), {
    target: { value: "Next set" },
  });
  await act(async () =>
    releaseAdSetSave?.(
      envelope({ id: "dddddddd-4444-4444-8444-dddddddddddd" }),
    ),
  );
  expect((screen.getByLabelText("New ad set") as HTMLInputElement).value).toBe(
    "Next set",
  );
});
it("preserves edits made while the same campaign's ad is saving", async () => {
  includeAdDrafts = true;
  holdAdSave = true;
  installFetch();
  render(<PaidAdvertisingSettings />);
  await openAdDraft();
  enterPrivateAdDraft();
  fireEvent.change(screen.getByLabelText("Ready image"), {
    target: { value: "cccccccc-4444-4444-8444-cccccccccccc" },
  });
  fireEvent.click(screen.getByRole("button", { name: "Save ad draft" }));
  await waitFor(() => expect(releaseAdSave).toBeDefined());
  fireEvent.change(screen.getByLabelText("Copy"), {
    target: { value: "Second copy" },
  });
  await act(async () =>
    releaseAdSave?.(envelope({ id: "dddddddd-4444-4444-8444-dddddddddddd" })),
  );
  expect((screen.getByLabelText("Copy") as HTMLTextAreaElement).value).toBe(
    "Second copy",
  );
  expect((screen.getByLabelText("New ad") as HTMLInputElement).value).toBe(
    "Workspace A ad",
  );
  expect(
    (screen.getByLabelText("Ready image") as HTMLSelectElement).value,
  ).toBe("cccccccc-4444-4444-8444-cccccccccccc");
});

it("retains a new draft after a same-session A to B to A round trip while the original A save finishes", async () => {
  includeAdDrafts = true;
  holdAdSave = true;
  installFetch();
  render(<PaidAdvertisingSettings />);
  await openAdDraft();
  enterPrivateAdDraft();
  fireEvent.change(screen.getByLabelText("Ready image"), {
    target: { value: "cccccccc-4444-4444-8444-cccccccccccc" },
  });
  fireEvent.click(screen.getByRole("button", { name: "Save ad draft" }));
  await waitFor(() => expect(releaseAdSave).toBeDefined());
  await openAdDraft(secondCampaignId);
  await openAdDraft(campaignId);
  enterPrivateAdDraft("Returned campaign A");
  holdAdSave = false;
  await act(async () =>
    releaseAdSave?.(envelope({ id: "dddddddd-4444-4444-8444-dddddddddddd" })),
  );
  expect((screen.getByLabelText("Copy") as HTMLTextAreaElement).value).toBe(
    "Returned campaign A private copy",
  );
  expect((screen.getByLabelText("New ad") as HTMLInputElement).value).toBe(
    "Returned campaign A ad",
  );
  expect(
    screen.queryByText(/Ad and ready image saved to the offline draft/),
  ).toBeNull();
});

const firstImage = {
  id: "cccccccc-4444-4444-8444-cccccccccccc",
  version: "1",
  mimeType: "image/png",
  bytes: 100,
  width: 2,
  height: 2,
};
const laterImage = {
  ...firstImage,
  id: "eeeeeeee-4444-4444-8444-eeeeeeeeeeee",
  version: "7",
  width: 3,
};
function imageFetch(handler: (url: URL) => Response | Promise<Response>) {
  installFetch();
  const fallback = context.fetch.getMockImplementation();
  if (!fallback) throw new Error("Install the controlled transport first.");
  context.fetch.mockImplementation(
    (input: RequestInfo | URL, init: RequestInit = {}) => {
      const url = new URL(String(input), window.location.origin);
      return url.pathname.endsWith("/creative-assets")
        ? handler(url)
        : fallback(input, init);
    },
  );
}
it("shows initial image failure and explicitly retries instead of reporting no images", async () => {
  includeAdDrafts = true;
  let fail = true;
  imageFetch(() =>
    fail
      ? apiError("INTERNAL_ERROR", "Images temporarily unavailable.", 500)
      : envelope({ items: [firstImage], nextCursor: null }),
  );
  render(<PaidAdvertisingSettings />);
  await openAdDraft();
  await screen.findByText("Images temporarily unavailable.");
  expect(
    screen.queryByText(
      "No ready Creative images are available in this workspace.",
    ),
  ).toBeNull();
  fail = false;
  fireEvent.click(screen.getByRole("button", { name: "Retry images" }));
  await screen.findByRole("option", { name: /image\/png/ });
});
it("loads beyond an empty eligible page, retries the same cursor and preserves exact choice", async () => {
  includeAdDrafts = true;
  let fail = true;
  const cursors: (string | null)[] = [];
  imageFetch((url) => {
    const cursor = url.searchParams.get("cursor");
    cursors.push(cursor);
    if (!cursor)
      return envelope({ items: [firstImage], nextCursor: "page-two" });
    if (cursor === "page-two" && fail)
      return apiError("INTERNAL_ERROR", "Next images unavailable.", 500);
    if (cursor === "page-two")
      return envelope({ items: [], nextCursor: "page-three" });
    return envelope({ items: [laterImage], nextCursor: null });
  });
  render(<PaidAdvertisingSettings />);
  await openAdDraft();
  fireEvent.change(screen.getByLabelText("Ready image"), {
    target: { value: firstImage.id },
  });
  fireEvent.click(screen.getByRole("button", { name: "Load more images" }));
  await screen.findByText("Next images unavailable.");
  expect(
    (screen.getByLabelText("Ready image") as HTMLSelectElement).value,
  ).toBe(firstImage.id);
  fail = false;
  fireEvent.click(screen.getByRole("button", { name: "Retry images" }));
  await waitFor(() =>
    expect(
      screen.getByRole("button", { name: "Load more images" }),
    ).toBeTruthy(),
  );
  fireEvent.click(screen.getByRole("button", { name: "Load more images" }));
  await screen.findByRole("option", { name: /3×2/ });
  fireEvent.change(screen.getByLabelText("Ready image"), {
    target: { value: laterImage.id },
  });
  fireEvent.change(screen.getByLabelText("New ad"), {
    target: { value: "Later image ad" },
  });
  fireEvent.click(screen.getByRole("button", { name: "Save ad draft" }));
  await waitFor(() => {
    const post = context.fetch.mock.calls.find(
      ([url, init]) => String(url).endsWith("/ads") && init?.method === "POST",
    );
    expect(JSON.parse(String(post?.[1]?.body)).ad).toMatchObject({
      creativeReference: laterImage.id,
      creativeVersion: "7",
    });
  });
  expect(cursors).toEqual([null, "page-two", "page-two", "page-three"]);
});
it("requires explicit reselection when refresh returns a different version of the same image", async () => {
  includeAdDrafts = true;
  let image = firstImage;
  imageFetch(() => envelope({ items: [image], nextCursor: null }));
  render(<PaidAdvertisingSettings />);
  await openAdDraft();
  fireEvent.change(screen.getByLabelText("Ready image"), {
    target: { value: firstImage.id },
  });
  fireEvent.change(screen.getByLabelText("New ad"), {
    target: { value: "Exact image ad" },
  });
  image = { ...firstImage, version: "2" };
  fireEvent.click(screen.getByRole("button", { name: "Refresh images" }));
  await screen.findByText(/selected image version is no longer/);
  expect(
    (screen.getByRole("button", { name: "Save ad draft" }) as HTMLButtonElement)
      .disabled,
  ).toBe(true);
  expect((screen.getByLabelText("New ad") as HTMLInputElement).value).toBe(
    "Exact image ad",
  );
  fireEvent.change(screen.getByLabelText("Ready image"), {
    target: { value: firstImage.id },
  });
  expect(
    (screen.getByRole("button", { name: "Save ad draft" }) as HTMLButtonElement)
      .disabled,
  ).toBe(false);
});
it.each(["workspace", "session", "role"] as const)(
  "fences a late image page after %s changes",
  async (change) => {
    includeAdDrafts = true;
    let release: ((value: Response) => void) | undefined;
    let reads = 0;
    imageFetch(() =>
      ++reads === 1
        ? new Promise<Response>((resolve) => {
            release = resolve;
          })
        : envelope({ items: [laterImage], nextCursor: null }),
    );
    const view = render(<PaidAdvertisingSettings />);
    await waitFor(() => expect(reads).toBe(1));
    if (change === "session")
      context.auth = { ...context.auth, sessionId: "session-b" };
    else
      context.workspace = {
        ...context.workspace,
        generation: 2,
        selectedWorkspace: {
          ...context.workspace.selectedWorkspace,
          ...(change === "workspace"
            ? { id: "bbbbbbbb-1111-4111-8111-bbbbbbbbbbbb" }
            : { role: "member" }),
        },
      };
    view.rerender(<PaidAdvertisingSettings />);
    await waitFor(() => expect(reads).toBe(2));
    await act(async () =>
      release?.(
        envelope({ items: [firstImage], nextCursor: "private-old-page" }),
      ),
    );
    if (change !== "role") {
      await openAdDraft();
      await screen.findByRole("option", { name: /3×2/ });
      expect(screen.queryByRole("option", { name: /2×2/ })).toBeNull();
      expect(
        screen.queryByRole("button", { name: "Load more images" }),
      ).toBeNull();
    } else expect(screen.queryByLabelText("Ready image")).toBeNull();
  },
);
