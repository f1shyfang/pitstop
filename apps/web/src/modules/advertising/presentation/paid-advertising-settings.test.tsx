import { clearChildCreatePageMetadata } from "./child-create-recovery";
// @vitest-environment jsdom

import { createHash, webcrypto } from "node:crypto";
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
import {
  type ChildCreateBody,
  childCreateCommandText,
} from "../application/child-create-contract";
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
let savedChildSets: Array<Record<string, unknown>> = [];
let savedChildAds: Array<Record<string, unknown>> = [];
let lastAdRequest: RequestInit | undefined;
let lastAdSetRequest: RequestInit | undefined;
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
          ads: savedChildAds.filter(
            (row) =>
              row.campaignId === id &&
              row.adSetId === "bbbbbbbb-4444-4444-8444-bbbbbbbbbbbb",
          ),
          archivedAt: null,
        },
        ...savedChildSets.filter((row) => row.campaignId === id),
      ]
    : savedChildSets.filter((row) => row.campaignId === id),
  startsAt: null as string | null,
  endsAt: null as string | null,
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
function childSuccess(
  init: RequestInit | undefined,
  operation: "adset.create" | "ad.create",
  id = "dddddddd-4444-4444-8444-dddddddddddd",
) {
  if (!init) throw Error("Missing child request fixture");
  const body = JSON.parse(String(init.body)) as ChildCreateBody;
  const parent =
    operation === "ad.create" ? "bbbbbbbb-4444-4444-8444-bbbbbbbbbbbb" : null;
  const requestKey = new Headers(init.headers).get("Idempotency-Key");
  const commandHash = createHash("sha256")
    .update(
      childCreateCommandText({
        operation,
        workspaceId: context.workspace.selectedWorkspace.id,
        actorId: context.workspace.actor.id,
        campaignId,
        adSetId: parent,
        body,
      }),
    )
    .digest("hex");
  const existing =
    operation === "adset.create"
      ? savedChildSets.find((row) => row.id === id)
      : savedChildAds.find((row) => row.id === id);
  const child = existing ?? {
    id,
    campaignId,
    adSetId: parent,
    ...("adSet" in body
      ? { ...body.adSet, ads: [], archivedAt: null }
      : { ...body.ad, archivedAt: null }),
  };
  if (!existing) {
    revision++;
    if (operation === "adset.create") savedChildSets.push(child);
    else savedChildAds.push(child);
  }
  return envelope({
    ...child,
    creationReceipt: {
      protocol: "advertising.child-create.v1",
      operation,
      requestKey,
      commandHash,
      childId: id,
      campaignId,
      adSetId: parent ?? id,
      campaignRevisionAfterCreate: body.expectedRevision + 1,
    },
    replayed: Boolean(existing),
  });
}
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
      ) {
        lastAdSetRequest = init;
        return new Promise<Response>((resolve) => {
          releaseAdSetSave = resolve;
        });
      } else if (url.pathname.endsWith("/ad-sets") && init.method === "POST") {
        lastAdSetRequest = init;
        return childSuccess(init, "adset.create");
      } else if (url.pathname.endsWith("/ads") && init.method === "POST") {
        lastAdRequest = init;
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
        return childSuccess(init, "ad.create");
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
  vi.stubGlobal("crypto", webcrypto);
  sessionStorage.clear();
  savedChildSets = [];
  savedChildAds = [];
  lastAdRequest = undefined;
  lastAdSetRequest = undefined;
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
  clearChildCreatePageMetadata();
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
  await waitFor(() =>
    expect(
      screen.queryByText(/Checking (ad set|ad) creation recovery/),
    ).toBeNull(),
  );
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
          ? childSuccess(lastAdRequest, "ad.create")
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
      releaseAdSave?.(childSuccess(lastAdRequest, "ad.create")),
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
    releaseAdSetSave?.(childSuccess(lastAdSetRequest, "adset.create")),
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
    releaseAdSave?.(childSuccess(lastAdRequest, "ad.create")),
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
    releaseAdSave?.(childSuccess(lastAdRequest, "ad.create")),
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

describe("saved offline hierarchy editing", () => {
  const setId = "bbbbbbbb-4444-4444-8444-bbbbbbbbbbbb",
    adId = "dddddddd-4444-4444-8444-dddddddddddd",
    imageId = "cccccccc-4444-4444-8444-cccccccccccc";
  const savedSet = () => ({
    id: setId,
    campaignId,
    name: "Saved ad set",
    targeting: { countries: ["AU", "NZ"], ages: { min: 25, max: 50 } },
    placements: { feeds: ["primary", "partner"], automatic: false },
    startsAt: "2027-07-14T03:45:00.000Z",
    endsAt: "2027-07-19T05:30:00.000Z",
    archivedAt: null as string | null,
    ads: [savedAd()],
  });
  const savedAd = () => ({
    id: adId,
    campaignId,
    adSetId: setId,
    name: "Saved ad",
    creativeReference: imageId,
    creativeVersion: "7",
    pageId: "preserve-page-id",
    message: "Original ad copy",
    destinationUrl: "https://example.invalid/original",
    providerImageHash: null,
    archivedAt: null as string | null,
  });
  function setup() {
    installFetch();
    const original = context.fetch.getMockImplementation();
    if (!original) throw Error("Missing transport");
    let row = {
      ...campaign(),
      cancellationState: "none",
      accountId: null,
      account: null,
      adSets: [savedSet()],
    };
    const commands: {
      path: string;
      body: {
        expectedRevision: number;
        adSet?: Record<string, unknown>;
        ad?: Record<string, unknown>;
      };
    }[] = [];
    context.fetch.mockImplementation(
      async (input: RequestInfo | URL, init: RequestInit = {}) => {
        const path = new URL(String(input), window.location.origin).pathname;
        if (path.endsWith(`/campaigns/${campaignId}`) && !init.method)
          return envelope(row);
        if (init.method === "PUT" && path.includes("/ad-sets/")) {
          const body = JSON.parse(String(init.body));
          commands.push({ path, body });
          if (body.expectedRevision !== row.revision)
            return apiError(
              "CONFLICT",
              "Campaign changed. Refresh and try again.",
              409,
            );
          if (body.adSet)
            row = {
              ...row,
              revision: row.revision + 1,
              adSets: [{ ...row.adSets[0], ...body.adSet }],
            };
          if (body.ad)
            row = {
              ...row,
              revision: row.revision + 1,
              adSets: [
                {
                  ...row.adSets[0],
                  ads: [{ ...row.adSets[0].ads[0], ...body.ad }],
                },
              ],
            };
          revision = row.revision;
          return envelope(body.adSet ? row.adSets[0] : row.adSets[0].ads[0]);
        }
        return original(input, init);
      },
    );
    const view = render(<PaidAdvertisingSettings />);
    return {
      view,
      commands,
      row: () => row,
      change: (value: typeof row) => {
        row = value;
        revision = row.revision;
      },
    };
  }
  const click = async (name: string) => {
    await act(async () =>
      fireEvent.click(screen.getByRole("button", { name })),
    );
  };
  const change = (label: string, value: string) =>
    fireEvent.change(screen.getByLabelText(label), { target: { value } });
  const open = async () => {
    fireEvent.change(await screen.findByLabelText("Open campaign draft"), {
      target: { value: campaignId },
    });
    await screen.findByRole("heading", { name: "Saved ad set" });
  };
  const puts = () =>
    context.fetch.mock.calls
      .filter(
        ([url, init]) =>
          init?.method === "PUT" && url.endsWith(`/campaigns/${campaignId}`),
      )
      .map(([, init]) => JSON.parse(String(init.body)));
  const capture = (match: (path: string, init: RequestInit) => boolean) => {
    const original = context.fetch.getMockImplementation();
    if (!original) throw Error("Missing controlled transport");
    let resolve!: (r: Response) => void;
    let called = 0;
    context.fetch.mockImplementation((url, init = {}) => {
      const path = new URL(String(url), window.location.origin).pathname;
      if (match(path, init) && !called++)
        return new Promise<Response>((r) => {
          resolve = r;
        });
      return original(url, init);
    });
    return {
      reply: async (r: Response) => {
        await act(async () => {
          resolve(r);
        });
      },
      count: () => called,
    };
  };
  it("fresh child GET must not authorize stale parent name save", async () => {
    const h = setup();
    await open();
    h.change({ ...h.row(), revision: 7, name: "Updated by another owner" });
    await click("Edit ad Saved ad");
    expect(screen.getByLabelText("Campaign name")).toHaveProperty(
      "value",
      "Updated by another owner",
    );
    await click("Save name");
    expect(puts()).not.toContainEqual({
      expectedRevision: 7,
      campaign: { name: "Draft" },
    });
  });
  it("editing only parent timezone cannot revert a newer budget or erase newer start", async () => {
    const h = setup();
    await open();
    change("Display timezone", "Europe/Paris");
    h.change({
      ...h.row(),
      revision: 7,
      amountMinor: "8900",
      startsAt: "2028-01-02T06:00:00.000Z",
    });
    await click("Edit ad set Saved ad set");
    expect(screen.getByLabelText("Display timezone")).toHaveProperty(
      "value",
      "Europe/Paris",
    );
    expect(screen.getByLabelText("Budget amount")).toHaveProperty(
      "value",
      "89.00",
    );
    expect(screen.getByLabelText("Starts at")).toHaveProperty(
      "value",
      "2028-01-02T07:00",
    );
    expect(
      screen.getByRole("button", { name: "Save budget and schedule" }),
    ).toHaveProperty("disabled", true);
    await click("Save budget and schedule");
    const bad = puts().find(
      (cmd) =>
        cmd.expectedRevision === 7 &&
        (Number(cmd.campaign.amount) === 25 || cmd.campaign.startsAt === null),
    );
    expect(bad).toBeUndefined();
    await click("Keep staged campaign edits at revision 7");
    await click("Edit ad Saved ad");
    expect(screen.getByLabelText("Display timezone")).toHaveProperty(
      "value",
      "Europe/Paris",
    );
    expect(screen.getByLabelText("Starts at")).toHaveProperty(
      "value",
      "2028-01-02T07:00",
    );
    await click("Save budget and schedule");
    expect(puts()[0]).toMatchObject({
      expectedRevision: 7,
      campaign: {
        amount: "89.00",
        timezone: "Europe/Paris",
      },
    });
    expect(puts()[0].campaign).not.toHaveProperty("startsAt");
  });
  it("stale budget-clear consent does not follow newly saved higher budget", async () => {
    const h = setup();
    await open();
    change("Saved Meta account", newAccount.id);
    const box = screen.getByLabelText(
      /I understand this account or currency change/,
    );
    fireEvent.click(box);
    h.change({ ...h.row(), revision: 7, amountMinor: "8900" });
    await click("Edit ad Saved ad");
    expect(
      screen.getByLabelText(/I understand this account or currency change/),
    ).toHaveProperty("checked", false);
    await click("Save account attachment");
    expect(
      puts().find(
        (c) =>
          c.expectedRevision === 7 &&
          c.campaign.acknowledgeBudgetClear === true,
      ),
    ).toBeUndefined();
  });
  it("current ad set select must not show B but send an archived A", async () => {
    includeAdDrafts = true;
    const h = setup();
    const other = "e1111111-4444-4444-8444-cccccccccccc";
    const otherSet = {
      ...savedSet(),
      id: other,
      name: "Other ad set",
      ads: [],
    };
    h.change({ ...h.row(), adSets: [savedSet(), otherSet] });
    await open();
    change("New ad", "New child");
    change("Ready image", imageId);
    expect(screen.getByLabelText("Ad set")).toHaveProperty("value", setId);
    h.change({
      ...h.row(),
      revision: 7,
      adSets: [
        {
          ...savedSet(),
          archivedAt: "2026-01-01T00:00:00.000Z",
          ads: [{ ...savedAd(), archivedAt: "2026-01-01T00:00:00.000Z" }],
        },
        otherSet,
      ],
    });
    await click("Edit ad set Other ad set");
    expect(
      screen.getByRole("button", { name: "Save ad draft" }),
    ).toHaveProperty("disabled", true);
    const observed = (screen.getByLabelText("Ad set") as HTMLSelectElement)
      .value;
    expect(screen.getByLabelText("Ready image")).toHaveProperty(
      "value",
      imageId,
    );
    await click("Save ad draft");
    const posted = context.fetch.mock.calls
      .filter(([url, init]) => init?.method === "POST" && url.endsWith("/ads"))
      .map(([url]) => url);
    expect(posted).toHaveLength(0);
    expect(observed).toBe(setId);
    change("Ad set", other);
    expect(
      screen.getByRole("button", { name: "Save ad draft" }),
    ).toHaveProperty("disabled", false);
  });
  it("edit only name preserves a server-supported empty-string ad message", async () => {
    const h = setup();
    h.change({
      ...h.row(),
      adSets: [{ ...savedSet(), ads: [{ ...savedAd(), message: "" }] }],
    });
    await open();
    await click("Edit ad Saved ad");
    change("Saved ad name", "New title");
    await click("Save ad changes");
    expect(h.commands[0].body.ad).toMatchObject({
      name: "New title",
      message: "",
    });
  });
  it("child save returning later revision cannot grant new account detach permission", async () => {
    const h = setup();
    await open();
    await click("Edit ad Saved ad");
    change("Saved ad message", "New");
    const held = capture(
      (path, init) => path.endsWith(`/campaigns/${campaignId}`) && !init.method,
    );
    await click("Save ad changes");
    const next = {
      ...h.row(),
      revision: 8,
      accountId: newAccount.id,
      account: {
        id: newAccount.id,
        name: newAccount.name,
        currency: "EUR",
        minorUnitExponent: 2,
        providerTimezone: newAccount.timezone,
        state: "connected",
      },
      amountMinor: null,
      currency: null,
      budgetMode: null,
    };
    h.change(Object.assign(h.row(), next));
    await held.reply(envelope(next));
    await click("Save account attachment");
    expect(
      puts().find(
        (x) => x.expectedRevision === 8 && x.campaign.accountId === null,
      ),
    ).toBeUndefined();
  });
  it("requires review of changed dirty parent fields while preserving edits", async () => {
    const h = setup();
    await open();
    change("Campaign name", "My title");
    h.change({ ...h.row(), revision: 7, name: "Another title" });
    await click("Edit ad Saved ad");
    expect(screen.getByLabelText("Campaign name")).toHaveProperty(
      "value",
      "My title",
    );
    expect(screen.getByRole("button", { name: "Save name" })).toHaveProperty(
      "disabled",
      true,
    );
    expect(screen.getByText(/Current name Another title/)).toBeTruthy();
    await click("Keep staged campaign edits at revision 7");
    await click("Save name");
    expect(puts()[0]).toEqual({
      expectedRevision: 7,
      campaign: { name: "My title" },
    });
  });
  it("advances parent CAS without a review when only child data changed", async () => {
    const h = setup();
    await open();
    change("Campaign name", "My title");
    h.change({ ...h.row(), revision: 7 });
    await click("Edit ad Saved ad");
    expect(
      screen.queryByRole("region", { name: "Changed campaign fields" }),
    ).toBeNull();
    await click("Save name");
    expect(puts()[0]).toEqual({
      expectedRevision: 7,
      campaign: { name: "My title" },
    });
  });
  it("preserves edits entered while a child refresh is held", async () => {
    const h = setup();
    await open();
    const held = capture(
      (path, init) => path.endsWith(`/campaigns/${campaignId}`) && !init.method,
    );
    await click("Edit ad Saved ad");
    change("Campaign name", "Typed while reading");
    h.change({ ...h.row(), revision: 7, name: "Remote title" });
    await held.reply(envelope(h.row()));
    expect(screen.getByLabelText("Campaign name")).toHaveProperty(
      "value",
      "Typed while reading",
    );
    expect(screen.getByRole("button", { name: "Save name" })).toHaveProperty(
      "disabled",
      true,
    );
  });
  it.each([
    "staged zone",
    "after child read",
    "staged amount",
    "exact minute control",
  ])("child read preserves untouched server instants %s", async (stage) => {
    const h = setup();
    await open();
    if (stage === "staged zone") change("Display timezone", "Europe/Paris");
    if (stage === "staged amount") change("Budget amount", "52");
    const startsAt =
        stage === "exact minute control"
          ? "2028-01-02T06:00:00.000Z"
          : "2028-01-02T06:00:37.123Z",
      endsAt =
        stage === "exact minute control"
          ? "2028-01-03T06:00:00.000Z"
          : "2028-01-03T06:00:52.986Z";
    h.change({
      ...h.row(),
      revision: 7,
      startsAt,
      endsAt,
      amountMinor: "8900",
    });
    await click("Edit ad set Saved ad set");
    if (stage === "staged zone" || stage === "staged amount")
      await click("Keep staged campaign edits at revision 7");
    else change("Budget amount", "52");
    await click("Save budget and schedule");
    const cmd = puts().find((x) => x.expectedRevision === 7);
    expect(cmd).toBeDefined();
    expect({
      start:
        cmd.campaign.startsAt === undefined ? startsAt : cmd.campaign.startsAt,
      end: cmd.campaign.endsAt === undefined ? endsAt : cmd.campaign.endsAt,
    }).toEqual({ start: startsAt, end: endsAt });
  });
  it.each(["unrelated name", "unrelated budget"])(
    "unchanged unresolved parent groups survive %s save",
    async (stage) => {
      const h = setup();
      await open();
      const isName = stage === "unrelated name";
      const mine = isName ? "Budget amount" : "Campaign name",
        value = isName ? "92" : "My staged name";
      change(mine, value);
      h.change({
        ...h.row(),
        revision: 7,
        amountMinor: "8900",
        name: "Other name",
      });
      await click("Edit ad Saved ad");
      expect(screen.getByLabelText(mine)).toHaveProperty("value", value);
      expect(
        screen.getByRole("region", { name: "Changed campaign fields" }),
      ).toBeTruthy();
      const held = capture(
        (path, init) =>
          path.endsWith(`/campaigns/${campaignId}`) && init.method === "PUT",
      );
      change(
        isName ? "Campaign name" : "Budget amount",
        isName ? "Accepted unrelated name" : "47",
      );
      await click(isName ? "Save name" : "Save budget and schedule");
      if (held.count() === 0) {
        expect(screen.getByLabelText(mine)).toHaveProperty("value", value);
        return;
      }
      const latest = {
        ...h.row(),
        revision: 8,
        ...(isName
          ? { name: "Accepted unrelated name" }
          : { amountMinor: "4700" }),
      };
      h.change(latest);
      await held.reply(envelope(latest));
      expect(screen.getByLabelText(mine)).toHaveProperty("value", value);
      expect(
        screen.getByRole("region", { name: "Changed campaign fields" }),
      ).toBeTruthy();
    },
  );

  it.each(["amount", "timezone"])(
    "preserves exact existing instants on a stable overview %s edit",
    async (field) => {
      const h = setup();
      const startsAt = "2028-01-02T06:00:37.123456Z",
        endsAt = "2028-01-03T06:00:52.986543Z";
      h.change({ ...h.row(), startsAt, endsAt });
      await open();
      change(
        field === "amount" ? "Budget amount" : "Display timezone",
        field === "amount" ? "52" : "Europe/Paris",
      );
      if (field === "timezone")
        expect(screen.getByLabelText("Starts at")).toHaveProperty(
          "value",
          "2028-01-02T07:00",
        );
      await click("Save budget and schedule");
      expect(puts()[0].campaign).not.toHaveProperty("startsAt");
      expect(puts()[0].campaign).not.toHaveProperty("endsAt");
    },
  );
  it.each(["start", "end", "clear"])(
    "changes only the deliberately edited %s time",
    async (field) => {
      const h = setup();
      h.change({
        ...h.row(),
        startsAt: "2028-01-02T06:00:37.123Z",
        endsAt: "2028-01-03T06:00:52.986Z",
      });
      await open();
      change(
        field === "end" ? "Ends at" : "Starts at",
        field === "clear"
          ? ""
          : field === "start"
            ? "2028-01-02T06:01"
            : "2028-01-03T06:01",
      );
      await click("Save budget and schedule");
      const body = puts()[0].campaign;
      expect(body).not.toHaveProperty(field === "end" ? "startsAt" : "endsAt");
      expect(body[field === "end" ? "endsAt" : "startsAt"]).toBe(
        field === "clear"
          ? null
          : field === "start"
            ? "2028-01-02T06:01:00.000Z"
            : "2028-01-03T06:01:00.000Z",
      );
    },
  );
  it.each(["name", "budget"])(
    "preserves unrelated staged data after %s save without prior review",
    async (group) => {
      const h = setup();
      await open();
      const name = group === "name";
      const mine = name ? "Budget amount" : "Campaign name",
        value = name ? "92" : "My staged name";
      change(mine, value);
      change(
        name ? "Campaign name" : "Budget amount",
        name ? "Submitted name" : "47",
      );
      const held = capture(
        (path, init) =>
          path.endsWith(`/campaigns/${campaignId}`) && init.method === "PUT",
      );
      await click(name ? "Save name" : "Save budget and schedule");
      const next = {
        ...h.row(),
        revision: 7,
        ...(name ? { name: "Submitted name" } : { amountMinor: "4700" }),
      };
      h.change(next);
      await held.reply(envelope(next));
      expect(screen.getByLabelText(mine)).toHaveProperty("value", value);
      expect(
        screen.queryByRole("region", { name: "Changed campaign fields" }),
      ).toBeNull();
    },
  );
  it("preserves later edits made during a successful section write", async () => {
    const h = setup();
    await open();
    change("Campaign name", "Submitted name");
    const held = capture(
      (path, init) =>
        path.endsWith(`/campaigns/${campaignId}`) && init.method === "PUT",
    );
    await click("Save name");
    change("Campaign name", "Later name");
    const next = { ...h.row(), revision: 7, name: "Submitted name" };
    h.change(next);
    await held.reply(envelope(next));
    expect(screen.getByLabelText("Campaign name")).toHaveProperty(
      "value",
      "Later name",
    );
    expect(screen.getByRole("button", { name: "Save name" })).toHaveProperty(
      "disabled",
      true,
    );
  });
  it.each(["name", "amount", "new blank start", "zone", "changed twice"])(
    "a new decision during save survives even when back to original %s",
    async (which) => {
      const h = setup();
      await open();
      const isName = which === "name" || which === "changed twice";
      const field = isName
        ? "Campaign name"
        : which === "amount"
          ? "Budget amount"
          : which === "zone"
            ? "Display timezone"
            : "Starts at";
      const action = isName ? "Save name" : "Save budget and schedule";
      const before = (screen.getByLabelText(field) as HTMLInputElement).value;
      const posted = isName
        ? "Submitted name"
        : which === "amount"
          ? "42"
          : which === "zone"
            ? "Europe/Paris"
            : "2028-01-02T06:00";
      change(field, posted);
      const held = capture(
        (path, init) =>
          path.endsWith(`/campaigns/${campaignId}`) && init.method === "PUT",
      );
      await click(action);
      expect(held.count()).toBe(1);
      const final = which === "changed twice" ? "Later edit" : before;
      expect(screen.getByLabelText(field)).toHaveProperty("disabled", false);
      change(field, final);
      expect(screen.getByLabelText(field)).toHaveProperty("value", final);
      const next = {
        ...h.row(),
        revision: 7,
        ...(isName
          ? { name: posted }
          : which === "amount"
            ? { amountMinor: "4200" }
            : which === "zone"
              ? { displayTimezone: posted }
              : { startsAt: `${posted}:00.000Z` }),
      };
      h.change(next);
      await held.reply(envelope(next));
      expect(screen.getByLabelText(field)).toHaveProperty("value", final);
      expect(screen.getByRole("button", { name: action })).toHaveProperty(
        "disabled",
        true,
      );
      const reread = capture(
        (path, init) =>
          path.endsWith(`/campaigns/${campaignId}`) && !init.method,
      );
      await click("Edit ad Saved ad");
      expect(screen.getByLabelText(field)).toHaveProperty("value", final);
      await reread.reply(envelope(next));
      expect(screen.getByLabelText(field)).toHaveProperty("value", final);
      expect(screen.getByRole("button", { name: action })).toHaveProperty(
        "disabled",
        true,
      );
      await click("Keep staged campaign edits at revision 7");
      expect(screen.getByLabelText(field)).toHaveProperty("value", final);
      expect(puts()).toHaveLength(1);
      await click(action);
      const reviewed = puts()[1];
      expect(reviewed.expectedRevision).toBe(7);
      if (isName) expect(reviewed.campaign.name).toBe(final);
      else if (which === "amount") expect(reviewed.campaign.amount).toBe(final);
      else if (which === "zone") expect(reviewed.campaign.timezone).toBe(final);
      else expect(reviewed.campaign.startsAt).toBeNull();
    },
  );

  it.each([
    "name unavailable",
    "name stale",
    "name lost",
    "budget unavailable",
    "budget lost",
    "budget stale",
    "name lost then stale",
    "budget lost then stale",
    "name refused",
  ])(
    "keeps a later edit after %s until a current campaign read",
    async (reason) => {
      const h = setup();
      await open();
      const name = reason.startsWith("name");
      const field = name ? "Campaign name" : "Budget amount";
      const initial = h.row();
      const before = (screen.getByLabelText(field) as HTMLInputElement).value;
      const posted = name ? "Submitted" : "42";
      change(field, posted);
      const parent = (path: string) =>
        path.endsWith(`/campaigns/${campaignId}`);
      const write = capture(
        (path, init) => parent(path) && init.method === "PUT",
      );
      await click(name ? "Save name" : "Save budget and schedule");
      expect(write.count()).toBe(1);
      change(field, before);
      const read = () => capture((path, init) => parent(path) && !init.method);
      const next = {
        ...initial,
        revision: 7,
        ...(name ? { name: posted } : { amountMinor: "4200" }),
      };
      const unavailable = () => apiError("INTERNAL_ERROR", "Reply lost", 503);
      if (reason.includes("refused"))
        await write.reply(apiError("VALIDATION_ERROR", "Invalid request", 400));
      else if (reason.includes("lost")) await write.reply(unavailable());
      else {
        const first = read();
        await write.reply(envelope(next));
        expect(first.count()).toBe(1);
        await first.reply(
          reason.includes("stale") ? envelope(initial) : unavailable(),
        );
      }
      expect(screen.getByLabelText(field)).toHaveProperty("value", before);
      if (reason.includes("then stale")) {
        const stale = read();
        await click("Edit ad Saved ad");
        await stale.reply(envelope(initial));
        expect(screen.getByLabelText(field)).toHaveProperty("value", before);
      }
      h.change(next);
      const later = read();
      await click(
        reason.includes("then stale")
          ? "Reload current draft"
          : "Edit ad Saved ad",
      );
      expect(later.count()).toBe(1);
      await later.reply(envelope(next));
      expect(puts()).toHaveLength(1);
      if (reason.includes("refused")) {
        expect(screen.getByLabelText(field)).toHaveProperty("value", posted);
        expect(
          screen.queryByRole("region", { name: "Changed campaign fields" }),
        ).toBeNull();
      } else {
        expect(screen.getByLabelText(field)).toHaveProperty("value", before);
        expect(
          screen.getByRole("region", { name: "Changed campaign fields" }),
        ).toBeTruthy();
        await click("Keep staged campaign edits at revision 7");
        await click(name ? "Save name" : "Save budget and schedule");
        expect(puts()[1].expectedRevision).toBe(7);
        expect(puts()[1].campaign[name ? "name" : "amount"]).toBe(before);
      }
    },
  );
  it.each([
    "name saved then 503",
    "name lost then 503",
    "budget saved then 408",
    "budget lost then 408",
    "budget lost then 409",
    "name repeated",
    "budget lost repeated",
  ])(
    "preserves a reverted edit through another uncertain save for %s",
    async (mode) => {
      const h = setup();
      await open();
      const name = mode.startsWith("name");
      const field = name ? "Campaign name" : "Budget amount";
      const button = name ? "Save name" : "Save budget and schedule";
      const original = (screen.getByLabelText(field) as HTMLInputElement).value;
      const submitted = name ? "Amended title" : "42";
      const next = {
        ...h.row(),
        revision: 7,
        ...(name ? { name: submitted } : { amountMinor: "4200" }),
      };
      const write = () =>
        capture(
          (path, init) =>
            path.endsWith(`/campaigns/${campaignId}`) && init.method === "PUT",
        );
      const read = () =>
        capture(
          (path, init) =>
            path.endsWith(`/campaigns/${campaignId}`) && !init.method,
        );
      change(field, submitted);
      const first = write();
      await click(button);
      change(field, original);
      h.change(next);
      if (mode.includes("lost"))
        await first.reply(apiError("INTERNAL_ERROR", "First reply lost", 503));
      else {
        const unavailable = read();
        await first.reply(envelope(next));
        await unavailable.reply(apiError("INTERNAL_ERROR", "Read failed", 503));
      }
      const attempts = mode.includes("repeated") ? 3 : 1;
      for (let i = 0; i < attempts; i++) {
        const retry = write();
        await click(button);
        expect(retry.count()).toBe(1);
        const put = puts()[i + 1];
        expect(put.expectedRevision).toBe(6);
        expect(put.campaign[name ? "name" : "amount"]).toBe(original);
        const status = mode.includes("409")
          ? 409
          : mode.includes("408")
            ? 408
            : 503;
        await retry.reply(
          apiError(
            status === 409 ? "CONFLICT" : "INTERNAL_ERROR",
            "Another unconfirmed save",
            status,
          ),
        );
      }
      await click("Edit ad Saved ad");
      expect(screen.getByLabelText(field)).toHaveProperty("value", original);
      expect(
        screen.getByRole("region", { name: "Changed campaign fields" }),
      ).toBeTruthy();
      expect(puts()).toHaveLength(attempts + 1);
      await click("Use current campaign fields");
      expect(screen.getByLabelText(field)).toHaveProperty(
        "value",
        name ? submitted : "42.00",
      );
    },
  );
  it("keeps a reverted pending group through an unrelated parent reload", async () => {
    const h = setup();
    await open();
    change("Campaign name", "Submitted");
    const write = capture(
      (path, init) =>
        path.endsWith(`/campaigns/${campaignId}`) && init.method === "PUT",
    );
    await click("Save name");
    change("Campaign name", "Draft");
    h.change({ ...h.row(), revision: 7, name: "Submitted" });
    await write.reply(envelope(h.row()));
    expect(screen.getByLabelText("Campaign name")).toHaveProperty(
      "value",
      "Draft",
    );
    change("Budget amount", "47");
    const budget = capture(
      (path, init) =>
        path.endsWith(`/campaigns/${campaignId}`) && init.method === "PUT",
    );
    await click("Save budget and schedule");
    h.change({ ...h.row(), revision: 8, amountMinor: "4700" });
    await budget.reply(envelope(h.row()));
    expect(screen.getByLabelText("Campaign name")).toHaveProperty(
      "value",
      "Draft",
    );
    expect(screen.getByRole("button", { name: "Save name" })).toHaveProperty(
      "disabled",
      true,
    );
    await click("Keep staged campaign edits at revision 8");
    const read = capture(
      (path, init) => path.endsWith(`/campaigns/${campaignId}`) && !init.method,
    );
    await click("Edit ad Saved ad");
    await read.reply(envelope(h.row()));
    expect(screen.getByLabelText("Campaign name")).toHaveProperty(
      "value",
      "Draft",
    );
    await click("Save name");
    expect(puts()[2]).toEqual({
      expectedRevision: 8,
      campaign: { name: "Draft" },
    });
  });
  it("respects a deliberate current-value choice while a reread is held", async () => {
    const h = setup();
    await open();
    change("Campaign name", "Submitted");
    const write = capture(
      (path, init) =>
        path.endsWith(`/campaigns/${campaignId}`) && init.method === "PUT",
    );
    await click("Save name");
    change("Campaign name", "Draft");
    h.change({ ...h.row(), revision: 7, name: "Submitted" });
    await write.reply(envelope(h.row()));
    const read = capture(
      (path, init) => path.endsWith(`/campaigns/${campaignId}`) && !init.method,
    );
    await click("Edit ad Saved ad");
    await click("Use current campaign fields");
    await read.reply(envelope(h.row()));
    expect(screen.getByLabelText("Campaign name")).toHaveProperty(
      "value",
      "Submitted",
    );
    expect(
      screen.queryByRole("region", { name: "Changed campaign fields" }),
    ).toBeNull();
  });
  it("preserves current budget acknowledgement during an unrelated name settlement", async () => {
    const h = setup();
    await open();
    change("Budget amount", "92");
    fireEvent.click(
      screen.getByLabelText(/I understand a currency\/account change/),
    );
    change("Campaign name", "Submitted");
    const write = capture(
      (path, init) =>
        path.endsWith(`/campaigns/${campaignId}`) && init.method === "PUT",
    );
    await click("Save name");
    h.change({ ...h.row(), revision: 7, name: "Submitted" });
    await write.reply(envelope(h.row()));
    expect(screen.getByLabelText("Budget amount")).toHaveProperty(
      "value",
      "92",
    );
    expect(
      screen.getByLabelText(/I understand a currency\/account change/),
    ).toHaveProperty("checked", true);
  });
  it("retires budget acknowledgement for a reverted amount after its submitted amount settles", async () => {
    const h = setup();
    await open();
    change("Budget amount", "42");
    fireEvent.click(
      screen.getByLabelText(/I understand a currency\/account change/),
    );
    const write = capture(
      (path, init) =>
        path.endsWith(`/campaigns/${campaignId}`) && init.method === "PUT",
    );
    await click("Save budget and schedule");
    change("Budget amount", "25.00");
    h.change({ ...h.row(), revision: 7, amountMinor: "4200" });
    await write.reply(envelope(h.row()));
    expect(screen.getByLabelText("Budget amount")).toHaveProperty(
      "value",
      "25.00",
    );
    expect(
      screen.getByLabelText(/I understand a currency\/account change/),
    ).toHaveProperty("checked", false);
    expect(
      screen.getByRole("button", { name: "Save budget and schedule" }),
    ).toHaveProperty("disabled", true);
  });
  it("edits a saved ad set with its exact full replacement and stable identity", async () => {
    const h = setup();
    fireEvent.change(await screen.findByLabelText("Open campaign draft"), {
      target: { value: campaignId },
    });
    await screen.findByRole("heading", { name: "Saved ad set" });
    await click("Edit ad set Saved ad set");
    fireEvent.change(screen.getByLabelText("Saved ad set name"), {
      target: { value: "New set name" },
    });
    await click("Save ad set changes");
    expect(h.commands).toHaveLength(1);
    expect(h.commands[0]).toEqual({
      path: `/api/advertising/${context.workspace.selectedWorkspace.id}/campaigns/${campaignId}/ad-sets/${setId}`,
      body: {
        expectedRevision: 6,
        adSet: {
          name: "New set name",
          targeting: savedSet().targeting,
          placements: savedSet().placements,
          startsAt: savedSet().startsAt,
          endsAt: savedSet().endsAt,
        },
      },
    });
    expect(h.row().adSets[0].id).toBe(setId);
  });
  it("edits ad copy while preserving page and exact saved Creative version", async () => {
    const h = setup();
    fireEvent.change(await screen.findByLabelText("Open campaign draft"), {
      target: { value: campaignId },
    });
    await screen.findByRole("heading", { name: "Saved ad set" });
    await click("Edit ad Saved ad");
    fireEvent.change(screen.getByLabelText("Saved ad name"), {
      target: { value: "New title" },
    });
    fireEvent.change(screen.getByLabelText("Saved ad message"), {
      target: { value: "Corrected copy" },
    });
    fireEvent.change(screen.getByLabelText("Saved destination URL"), {
      target: { value: "https://example.invalid/revised?q=one" },
    });
    await click("Save ad changes");
    expect(h.commands).toHaveLength(1);
    expect(h.commands[0].body).toEqual({
      expectedRevision: 6,
      ad: {
        name: "New title",
        message: "Corrected copy",
        destinationUrl: "https://example.invalid/revised?q=one",
        pageId: "preserve-page-id",
        creativeReference: imageId,
        creativeVersion: "7",
      },
    });
    expect(h.row().adSets[0].ads[0].id).toBe(adId);
  });
  it("preserves staged text through conflict and requires deliberate current revision review", async () => {
    const h = setup();
    fireEvent.change(await screen.findByLabelText("Open campaign draft"), {
      target: { value: campaignId },
    });
    await screen.findByRole("heading", { name: "Saved ad set" });
    await click("Edit ad Saved ad");
    fireEvent.change(screen.getByLabelText("Saved ad message"), {
      target: { value: "My retained edit" },
    });
    h.change({ ...h.row(), revision: 7 });
    await click("Save ad changes");
    expect(screen.getByLabelText("Saved ad message")).toHaveProperty(
      "value",
      "My retained edit",
    );
    await click("Reload current draft");
    expect(h.commands).toHaveLength(1);
    expect(
      screen.getByRole("button", { name: "Save ad changes" }),
    ).toHaveProperty("disabled", true);
    await click("Keep staged edits and use this revision");
    await click("Save ad changes");
    expect(h.commands[1].body.expectedRevision).toBe(7);
    expect(h.commands[1].body.ad?.message).toBe("My retained edit");
  });
  it.each(["member", "cancelled", "archived"])(
    "keeps saved-child editing unavailable for %s",
    async (mode) => {
      if (mode === "member")
        context.workspace.selectedWorkspace.role = "member";
      const h = setup();
      if (mode === "cancelled")
        h.change({ ...h.row(), cancellationState: "cancelled" });
      if (mode === "archived")
        h.change({
          ...h.row(),
          adSets: [
            { ...h.row().adSets[0], archivedAt: "2026-01-01T00:00:00Z" },
          ],
        });
      fireEvent.change(await screen.findByLabelText("Open campaign draft"), {
        target: { value: campaignId },
      });
      await screen.findByRole("heading", { name: /Saved ad set/ });
      expect(
        screen.queryByRole("button", { name: "Edit ad Saved ad" }),
      ).toBeNull();
      expect(
        screen.queryByRole("button", { name: "Edit ad set Saved ad set" }),
      ).toBeNull();
      expect(h.commands).toHaveLength(0);
    },
  );
  it("preserves unrelated new campaign, set and ad fields through child reads and save", async () => {
    const h = setup();
    fireEvent.change(await screen.findByLabelText("Open campaign draft"), {
      target: { value: campaignId },
    });
    await screen.findByRole("heading", { name: "Saved ad set" });
    enterPrivateAdDraft("Later draft");
    fireEvent.change(screen.getByLabelText("Campaign name"), {
      target: { value: "My unsaved campaign" },
    });
    fireEvent.change(screen.getByLabelText("Budget amount"), {
      target: { value: "42.50" },
    });
    await click("Edit ad Saved ad");
    fireEvent.change(screen.getByLabelText("Saved ad message"), {
      target: { value: "Saved child correction" },
    });
    await click("Save ad changes");
    expect(screen.getByLabelText("Campaign name")).toHaveProperty(
      "value",
      "My unsaved campaign",
    );
    expect(screen.getByLabelText("Budget amount")).toHaveProperty(
      "value",
      "42.50",
    );
    expect(screen.getByLabelText("New ad set")).toHaveProperty(
      "value",
      "Later draft ad set",
    );
    expect(screen.getByLabelText("New ad")).toHaveProperty(
      "value",
      "Later draft ad",
    );
    expect(screen.getByLabelText("Copy")).toHaveProperty(
      "value",
      "Later draft private copy",
    );
    expect(h.commands).toHaveLength(1);
  });
  it.each(["actor", "workspace", "session", "generation"])(
    "does not publish held child save after %s replacement",
    async (change) => {
      const h = setup();
      fireEvent.change(await screen.findByLabelText("Open campaign draft"), {
        target: { value: campaignId },
      });
      await screen.findByRole("heading", { name: "Saved ad set" });
      await click("Edit ad Saved ad");
      let finish!: (value: Response) => void;
      const original = context.fetch.getMockImplementation();
      if (!original) throw Error("Missing transport");
      context.fetch.mockImplementation(
        (input: RequestInfo | URL, init: RequestInit = {}) =>
          init.method === "PUT" && String(input).includes("/ad-sets/")
            ? new Promise<Response>((resolve) => {
                finish = resolve;
              })
            : original(input, init),
      );
      await click("Save ad changes");
      if (change === "actor")
        context.workspace.actor = {
          id: "eeeeeeee-1111-4111-8111-eeeeeeeeeeee",
        };
      if (change === "workspace")
        context.workspace.selectedWorkspace = {
          ...context.workspace.selectedWorkspace,
          id: "eeeeeeee-2222-4222-8222-eeeeeeeeeeee",
        };
      if (change === "session")
        context.auth = { ...context.auth, sessionId: "new-session" };
      if (change === "generation") context.workspace.generation++;
      h.view.rerender(<PaidAdvertisingSettings />);
      await act(async () => finish(envelope(savedAd())));
      expect(screen.queryByLabelText("Saved ad message")).toBeNull();
      expect(
        screen.queryByText(
          "Save response received. Review current saved fields.",
        ),
      ).toBeNull();
    },
  );
});

it("retains the original keyed child command after a committed POST response is dropped", async () => {
  includeAdDrafts = true;
  installFetch();
  const normal = context.fetch.getMockImplementation();
  const writes: RequestInit[] = [];
  context.fetch.mockImplementation(
    async (input: RequestInfo | URL, init: RequestInit = {}) => {
      if (String(input).endsWith("/ad-sets") && init.method === "POST") {
        writes.push(init);
        const response = childSuccess(init, "adset.create");
        if (writes.length === 1)
          throw new TypeError("Synthetic lost response after commit");
        return response;
      }
      return normal?.(input, init);
    },
  );
  render(<PaidAdvertisingSettings />);
  await openAdDraft();
  fireEvent.change(screen.getByLabelText("New ad set"), {
    target: { value: "Lost saved set" },
  });
  fireEvent.click(screen.getByRole("button", { name: "Add ad set" }));
  await waitFor(() => expect(writes).toHaveLength(1));
  expect(new Headers(writes[0].headers).get("Idempotency-Key")).toMatch(
    /^[0-9a-f-]{36}$/,
  );
  expect(
    await screen.findByRole("button", {
      name: "Retry original ad set creation",
    }),
  ).toBeTruthy();
  expect(screen.getByRole("button", { name: "Add ad set" })).toHaveProperty(
    "disabled",
    true,
  );
  fireEvent.change(screen.getByLabelText("New ad set"), {
    target: { value: "Newer staged set" },
  });
  fireEvent.click(
    screen.getByRole("button", { name: "Retry original ad set creation" }),
  );
  await screen.findByText(
    "Ad set creation verified. Current hierarchy reloaded. No provider action was taken.",
  );
  expect(writes).toHaveLength(2);
  expect(writes[1].body).toBe(writes[0].body);
  expect(new Headers(writes[1].headers).get("Idempotency-Key")).toBe(
    new Headers(writes[0].headers).get("Idempotency-Key"),
  );
  expect(screen.getByLabelText("New ad set")).toHaveProperty(
    "value",
    "Newer staged set",
  );
  expect(savedChildSets).toHaveLength(1);
});

async function loseSetCreation(strict = false) {
  includeAdDrafts = true;
  installFetch();
  const normal = context.fetch.getMockImplementation();
  let receipt: Record<string, unknown> | undefined;
  const writes: RequestInit[] = [];
  const reads: Array<{ url: string; init: RequestInit }> = [];
  context.fetch.mockImplementation(
    async (input: RequestInfo | URL, init: RequestInit = {}) => {
      if (String(input).endsWith("/ad-sets")) {
        if (init.method === "POST") {
          writes.push(init);
          const response = childSuccess(init, "adset.create");
          receipt = (await response.clone().json()).data.creationReceipt;
          throw TypeError("Synthetic lost response");
        }
        reads.push({ url: String(input), init });
        return envelope(receipt);
      }
      return normal?.(input, init);
    },
  );
  const view = render(
    strict ? (
      <StrictMode>
        <PaidAdvertisingSettings />
      </StrictMode>
    ) : (
      <PaidAdvertisingSettings />
    ),
  );
  await openAdDraft();
  fireEvent.change(screen.getByLabelText("New ad set"), {
    target: { value: "Original private set" },
  });
  fireEvent.change(screen.getByLabelText("Country code"), {
    target: { value: "AU" },
  });
  fireEvent.click(screen.getByRole("button", { name: "Add ad set" }));
  await screen.findByRole("button", { name: "Retry original ad set creation" });
  return { view, writes, reads, receipt: () => receipt, normal };
}
it("uses only a scoped ID/hash marker and explicit header receipt check after remount, preserving a new draft", async () => {
  const fixture = await loseSetCreation();
  const raw = Array.from({ length: sessionStorage.length }, (_, i) =>
    sessionStorage.getItem(sessionStorage.key(i) ?? ""),
  ).join("");
  for (const text of [
    "Original private set",
    "countries",
    "facebook",
    "session-a",
    "targeting",
  ])
    expect(raw).not.toContain(text);
  expect(raw).toContain("commandHash");
  fixture.view.unmount();
  render(<PaidAdvertisingSettings />);
  await openAdDraft();
  await screen.findByRole("button", { name: "Check original ad set creation" });
  expect(fixture.writes).toHaveLength(1);
  expect(fixture.reads).toHaveLength(0);
  fireEvent.change(screen.getByLabelText("New ad set"), {
    target: { value: "New local set" },
  });
  fireEvent.click(
    screen.getByRole("button", { name: "Check original ad set creation" }),
  );
  await screen.findByText(
    "Ad set creation verified. Current hierarchy reloaded. No provider action was taken.",
  );
  expect(fixture.writes).toHaveLength(1);
  expect(fixture.reads).toHaveLength(1);
  expect(new URL(fixture.reads[0].url, window.location.origin).search).toBe("");
  expect(
    new Headers(fixture.reads[0].init.headers).get("Idempotency-Key"),
  ).toBe(new Headers(fixture.writes[0].headers).get("Idempotency-Key"));
  expect(screen.getByLabelText("New ad set")).toHaveProperty(
    "value",
    "New local set",
  );
  expect(sessionStorage.length).toBe(0);
});
it("verifies exact re-entered original details after reload and submits only on a separate retry click", async () => {
  const fixture = await loseSetCreation();
  fixture.view.unmount();
  render(<PaidAdvertisingSettings />);
  await openAdDraft();
  await screen.findByRole("button", { name: "Verify original ad set details" });
  fireEvent.change(screen.getByLabelText("New ad set"), {
    target: { value: "Changed" },
  });
  fireEvent.click(
    screen.getByRole("button", { name: "Verify original ad set details" }),
  );
  await screen.findByText(
    "These details do not match the original creation. Review every original field and parent.",
  );
  expect(fixture.writes).toHaveLength(1);
  fireEvent.change(screen.getByLabelText("New ad set"), {
    target: { value: "Original private set" },
  });
  fireEvent.change(screen.getByLabelText("Country code"), {
    target: { value: "AU" },
  });
  fireEvent.click(
    screen.getByRole("button", { name: "Verify original ad set details" }),
  );
  await screen.findByText(
    "Original details verified. Retry is a separate explicit action.",
  );
  expect(fixture.writes).toHaveLength(1);
  context.fetch.mockImplementation(
    async (input: RequestInfo | URL, init: RequestInit = {}) => {
      if (String(input).endsWith("/ad-sets") && init.method === "POST") {
        fixture.writes.push(init);
        return childSuccess(init, "adset.create");
      }
      return fixture.normal?.(input, init);
    },
  );
  fireEvent.click(
    screen.getByRole("button", { name: "Retry original ad set creation" }),
  );
  await screen.findByText(
    "Ad set creation verified. Current hierarchy reloaded. No provider action was taken.",
  );
  expect(fixture.writes[1].body).toBe(fixture.writes[0].body);
  expect(new Headers(fixture.writes[1].headers).get("Idempotency-Key")).toBe(
    new Headers(fixture.writes[0].headers).get("Idempotency-Key"),
  );
  expect(savedChildSets).toHaveLength(1);
});
it.each(["hash", "child", "operation", "key", "revision"] as const)(
  "keeps a malformed %s acknowledgement unresolved",
  async (mode) => {
    includeAdDrafts = true;
    installFetch();
    const normal = context.fetch.getMockImplementation();
    context.fetch.mockImplementation(
      async (input: RequestInfo | URL, init: RequestInit = {}) => {
        if (String(input).endsWith("/ad-sets") && init.method === "POST") {
          const data = (await childSuccess(init, "adset.create").json()).data;
          if (mode === "hash")
            data.creationReceipt.commandHash = "f".repeat(64);
          if (mode === "child") data.id = secondCampaignId;
          if (mode === "operation")
            data.creationReceipt.operation = "ad.create";
          if (mode === "key")
            data.creationReceipt.requestKey = "different-key-00001";
          if (mode === "revision")
            data.creationReceipt.campaignRevisionAfterCreate++;
          return envelope(data);
        }
        return normal?.(input, init);
      },
    );
    render(<PaidAdvertisingSettings />);
    await openAdDraft();
    fireEvent.change(screen.getByLabelText("New ad set"), {
      target: { value: "Unverified set" },
    });
    fireEvent.click(screen.getByRole("button", { name: "Add ad set" }));
    await screen.findByRole("button", {
      name: "Retry original ad set creation",
    });
    expect(screen.getByRole("button", { name: "Add ad set" })).toHaveProperty(
      "disabled",
      true,
    );
    expect(screen.getByLabelText("New ad set")).toHaveProperty(
      "value",
      "Unverified set",
    );
    expect(
      screen.queryByText(
        "Ad set creation verified. Current hierarchy reloaded. No provider action was taken.",
      ),
    ).toBeNull();
  },
);
it("does not let a missing receipt or stale hierarchy imply a fresh creation", async () => {
  const fixture = await loseSetCreation();
  fixture.view.unmount();
  revision = 6;
  render(<PaidAdvertisingSettings />);
  await openAdDraft();
  await screen.findByRole("button", { name: "Check original ad set creation" });
  context.fetch.mockImplementation(
    async (input: RequestInfo | URL, init: RequestInit = {}) =>
      String(input).endsWith("/ad-sets") && !init.method
        ? apiError("NOT_FOUND", "No receipt", 404)
        : fixture.normal?.(input, init),
  );
  fireEvent.click(
    screen.getByRole("button", { name: "Check original ad set creation" }),
  );
  await screen.findByText(
    "No creation receipt was found. The original request may still be unresolved.",
  );
  expect(screen.getByRole("button", { name: "Add ad set" })).toHaveProperty(
    "disabled",
    true,
  );
  expect(
    screen.queryByRole("button", {
      name: "Retire stale ad set creation request",
    }),
  ).toBeNull();
  expect(fixture.writes).toHaveLength(1);
});
it("allows explicit retirement only after fresh advanced hierarchy then a subsequent missing receipt", async () => {
  const fixture = await loseSetCreation();
  await screen.findByRole("button", { name: "Check original ad set creation" });
  const order: string[] = [];
  context.fetch.mockImplementation(
    async (input: RequestInfo | URL, init: RequestInit = {}) => {
      if (String(input).endsWith("/ad-sets") && !init.method) {
        order.push("receipt404");
        return apiError("NOT_FOUND", "No receipt", 404);
      }
      if (String(input).endsWith(`/campaigns/${campaignId}`) && !init.method)
        order.push("current");
      return fixture.normal?.(input, init);
    },
  );
  fireEvent.click(
    screen.getByRole("button", { name: "Check original ad set creation" }),
  );
  await screen.findByRole("button", {
    name: "Retire stale ad set creation request",
  });
  expect(order).toEqual(["receipt404", "current", "receipt404"]);
  expect(screen.getByRole("button", { name: "Add ad set" })).toHaveProperty(
    "disabled",
    true,
  );
  fireEvent.click(
    screen.getByRole("button", {
      name: "Retire stale ad set creation request",
    }),
  );
  expect(fixture.writes).toHaveLength(1);
  expect(sessionStorage.length).toBe(0);
});

it("replays exact ad Creative identity after image choices change and retains later copy", async () => {
  includeAdDrafts = true;
  installFetch();
  const normal = context.fetch.getMockImplementation();
  const writes: RequestInit[] = [];
  let newer = false;
  context.fetch.mockImplementation(
    async (input: RequestInfo | URL, init: RequestInit = {}) => {
      const path = new URL(String(input), window.location.origin).pathname;
      if (path.endsWith("/ads") && init.method === "POST") {
        writes.push(init);
        const response = childSuccess(init, "ad.create");
        if (writes.length === 1) throw TypeError("Lost persisted ad reply");
        return response;
      }
      if (path.endsWith("/creative-assets") && newer)
        return envelope([{ ...firstImage, version: "2" }]);
      return normal?.(input, init);
    },
  );
  render(<PaidAdvertisingSettings />);
  await openAdDraft();
  enterPrivateAdDraft();
  fireEvent.change(screen.getByLabelText("Ready image"), {
    target: { value: firstImage.id },
  });
  fireEvent.click(screen.getByRole("button", { name: "Save ad draft" }));
  await screen.findByRole("button", { name: "Retry original ad creation" });
  fireEvent.change(screen.getByLabelText("Copy"), {
    target: { value: "Later staged copy" },
  });
  newer = true;
  fireEvent.click(screen.getByRole("button", { name: "Refresh images" }));
  await screen.findByText(
    "The selected image version is no longer in these choices. Select a current image before saving.",
  );
  fireEvent.click(
    screen.getByRole("button", { name: "Retry original ad creation" }),
  );
  await screen.findByText(
    "Ad creation verified. Current hierarchy reloaded. No provider action was taken.",
  );
  expect(writes[1].body).toBe(writes[0].body);
  expect(JSON.parse(String(writes[1].body)).ad).toMatchObject({
    creativeReference: firstImage.id,
    creativeVersion: "1",
    message: "Workspace A private copy",
  });
  expect(screen.getByLabelText("Copy")).toHaveProperty(
    "value",
    "Later staged copy",
  );
  expect(savedChildAds).toHaveLength(1);
});
it("does not replace or clear a newer recovery marker when an earlier creation completes", async () => {
  includeAdDrafts = true;
  holdAdSetSave = true;
  installFetch();
  render(<PaidAdvertisingSettings />);
  await openAdDraft();
  fireEvent.change(screen.getByLabelText("New ad set"), {
    target: { value: "First" },
  });
  fireEvent.click(screen.getByRole("button", { name: "Add ad set" }));
  await waitFor(() => expect(releaseAdSetSave).toBeDefined());
  const storageKey = sessionStorage.key(0) ?? "";
  const marker = JSON.parse(sessionStorage.getItem(storageKey) ?? "{}");
  const newer = {
    ...marker,
    requestKey: "newer-creation-key-001",
    commandHash: "f".repeat(64),
  };
  const raw = JSON.stringify(newer);
  sessionStorage.setItem(storageKey, raw);
  await act(async () =>
    releaseAdSetSave?.(childSuccess(lastAdSetRequest, "adset.create")),
  );
  await screen.findByText(
    "Another creation request is retained. Check its original receipt.",
  );
  expect(sessionStorage.getItem(storageKey)).toBe(raw);
  expect(screen.getByRole("button", { name: "Add ad set" })).toHaveProperty(
    "disabled",
    true,
  );
  expect(
    screen.queryByRole("button", { name: "Retry original ad set creation" }),
  ).toBeNull();
});
it("does not overwrite a corrupted marker or silently enable a fresh request", async () => {
  const fixture = await loseSetCreation();
  const key = sessionStorage.key(0) ?? "";
  fixture.view.unmount();
  sessionStorage.setItem(key, "not-json");
  render(<PaidAdvertisingSettings />);
  await openAdDraft();
  await screen.findByText(
    "Stored creation recovery is invalid. Check the current hierarchy before seeking recovery support.",
  );
  expect(screen.getByRole("button", { name: "Add ad set" })).toHaveProperty(
    "disabled",
    true,
  );
  expect(sessionStorage.getItem(key)).toBe("not-json");
  expect(fixture.writes).toHaveLength(1);
});
it("keeps an in-memory exact retry and warns when durable storage is unavailable", async () => {
  const spy = vi.spyOn(Storage.prototype, "setItem").mockImplementation(() => {
    throw Error("Storage unavailable");
  });
  try {
    const fixture = await loseSetCreation();
    await screen.findByText(
      "Recovery after reloading this page is unavailable. Keep this page open for an exact retry.",
    );
    expect(sessionStorage.length).toBe(0);
    expect(fixture.writes).toHaveLength(1);
    expect(
      screen.getByRole("button", { name: "Retry original ad set creation" }),
    ).toBeTruthy();
  } finally {
    spy.mockRestore();
  }
});
it.each(["member", "cancelled", "archived"] as const)(
  "denies fresh child submission in current %s state",
  async (mode) => {
    includeAdDrafts = true;
    if (mode === "member") context.workspace.selectedWorkspace.role = "member";
    installFetch();
    const normal = context.fetch.getMockImplementation();
    context.fetch.mockImplementation(
      async (input: RequestInfo | URL, init: RequestInit = {}) => {
        if (
          String(input).endsWith(`/campaigns/${campaignId}`) &&
          !init.method
        ) {
          const row = campaign();
          if (mode === "archived") row.lifecycle = "archived";
          if (mode === "cancelled")
            Object.assign(row, { cancellationState: "cancelled" });
          return envelope(row);
        }
        return normal?.(input, init);
      },
    );
    render(<PaidAdvertisingSettings />);
    await openAdDraft();
    fireEvent.change(screen.getByLabelText("New ad set"), {
      target: { value: "Refused" },
    });
    const button = screen.getByRole("button", { name: "Add ad set" });
    expect(button).toHaveProperty("disabled", true);
    fireEvent.submit(button.closest("form") as HTMLFormElement);
    await act(async () => {});
    expect(
      context.fetch.mock.calls.filter(
        ([path, init]) =>
          String(path).endsWith("/ad-sets") && init?.method === "POST",
      ),
    ).toHaveLength(0);
  },
);

it("retains one exact request through StrictMode effect restart without automatic receipt or POST retries", async () => {
  const fixture = await loseSetCreation(true);
  expect(fixture.writes).toHaveLength(1);
  expect(fixture.reads).toHaveLength(0);
  fireEvent.click(
    screen.getByRole("button", { name: "Check original ad set creation" }),
  );
  await screen.findByText(
    "Ad set creation verified. Current hierarchy reloaded. No provider action was taken.",
  );
  expect(fixture.writes).toHaveLength(1);
  expect(fixture.reads).toHaveLength(1);
});
it("does not retire a reloaded marker from revision and 404 alone before verifying its original command", async () => {
  const fixture = await loseSetCreation();
  fixture.view.unmount();
  render(<PaidAdvertisingSettings />);
  await openAdDraft();
  await screen.findByRole("button", { name: "Check original ad set creation" });
  context.fetch.mockImplementation(
    async (input: RequestInfo | URL, init: RequestInit = {}) =>
      String(input).endsWith("/ad-sets") && !init.method
        ? apiError("NOT_FOUND", "No receipt", 404)
        : fixture.normal?.(input, init),
  );
  fireEvent.click(
    screen.getByRole("button", { name: "Check original ad set creation" }),
  );
  await screen.findByText(
    "The campaign advanced and its receipt is absent. Verify the re-entered original details before checking retirement.",
  );
  expect(
    screen.queryByRole("button", {
      name: "Retire stale ad set creation request",
    }),
  ).toBeNull();
  expect(screen.getByRole("button", { name: "Add ad set" })).toHaveProperty(
    "disabled",
    true,
  );
});
it("does not offer a new POST after an acknowledged receipt when current hierarchy readback is stale", async () => {
  includeAdDrafts = true;
  installFetch();
  const normal = context.fetch.getMockImplementation();
  let wrote = false;
  context.fetch.mockImplementation(
    async (input: RequestInfo | URL, init: RequestInit = {}) => {
      if (String(input).endsWith("/ad-sets") && init.method === "POST") {
        wrote = true;
        return childSuccess(init, "adset.create");
      }
      if (
        wrote &&
        String(input).endsWith(`/campaigns/${campaignId}`) &&
        !init.method
      )
        return envelope({ ...campaign(), revision: 6 });
      return normal?.(input, init);
    },
  );
  render(<PaidAdvertisingSettings />);
  await openAdDraft();
  fireEvent.change(screen.getByLabelText("New ad set"), {
    target: { value: "Acknowledged" },
  });
  fireEvent.click(screen.getByRole("button", { name: "Add ad set" }));
  await screen.findByText(
    "Creation is acknowledged. Reload its receipt and current hierarchy before another creation.",
  );
  expect(
    screen.queryByRole("button", { name: "Retry original ad set creation" }),
  ).toBeNull();
  expect(screen.getByRole("button", { name: "Add ad set" })).toHaveProperty(
    "disabled",
    true,
  );
  expect(
    screen.getByRole("button", { name: "Check original ad set creation" }),
  ).toBeTruthy();
});

it.each(["session", "actor", "workspace", "role"] as const)(
  "does not recover or dispatch an original marker in a changed %s authority",
  async (change) => {
    const fixture = await loseSetCreation();
    const raw = Array.from({ length: sessionStorage.length }, (_, i) =>
      sessionStorage.getItem(sessionStorage.key(i) ?? ""),
    );
    if (change === "session")
      context.auth = { ...context.auth, sessionId: "session-new" };
    if (change === "actor")
      context.workspace = {
        ...context.workspace,
        actor: { id: "bbbbbbbb-bbbb-4bbb-8bbb-bbbbbbbbbbbb" },
        generation: 2,
      };
    if (change === "workspace")
      context.workspace = {
        ...context.workspace,
        selectedWorkspace: {
          ...context.workspace.selectedWorkspace,
          id: "cccccccc-1111-4111-8111-cccccccccccc",
        },
        generation: 2,
      };
    if (change === "role")
      context.workspace = {
        ...context.workspace,
        selectedWorkspace: {
          ...context.workspace.selectedWorkspace,
          role: "member",
        },
        generation: 2,
      };
    fixture.view.rerender(<PaidAdvertisingSettings />);
    await openAdDraft();
    expect(
      screen.queryByRole("button", { name: "Check original ad set creation" }),
    ).toBeNull();
    expect(
      screen.queryByRole("button", { name: "Retry original ad set creation" }),
    ).toBeNull();
    expect(screen.getByLabelText("New ad set")).toHaveProperty("value", "");
    expect(fixture.writes).toHaveLength(1);
    expect(fixture.reads).toHaveLength(0);
    expect(
      Array.from({ length: sessionStorage.length }, (_, i) =>
        sessionStorage.getItem(sessionStorage.key(i) ?? ""),
      ),
    ).toEqual(raw);
  },
);

it.each(["last archived", "still active", "committed archived"] as const)(
  "independent W07 can recover a missing ad after remount with its parent %s",
  async (mode) => {
    includeAdDrafts = true;
    installFetch();
    const normal = context.fetch.getMockImplementation();
    const writes: RequestInit[] = [];
    let after = false,
      receipt: unknown;
    context.fetch.mockImplementation(
      async (input: RequestInfo | URL, init: RequestInit = {}) => {
        if (String(input).endsWith("/ads")) {
          if (init.method === "POST") {
            writes.push(init);
            if (mode === "committed archived")
              receipt = (await childSuccess(init, "ad.create").json()).data
                .creationReceipt;
            throw TypeError("Dropped response");
          }
          return receipt
            ? envelope(receipt)
            : apiError("NOT_FOUND", "No receipt", 404);
        }
        if (
          after &&
          String(input).endsWith(`/campaigns/${campaignId}`) &&
          !init.method
        ) {
          const row = campaign();
          return envelope({
            ...row,
            adSets: row.adSets.map((set) => ({
              ...set,
              archivedAt:
                mode === "still active" ? null : "2026-12-17T00:00:00.000Z",
            })),
          });
        }
        return normal?.(input, init);
      },
    );
    const view = render(<PaidAdvertisingSettings />);
    await openAdDraft();
    enterPrivateAdDraft();
    fireEvent.change(screen.getByLabelText("Ready image"), {
      target: { value: firstImage.id },
    });
    fireEvent.click(screen.getByRole("button", { name: "Save ad draft" }));
    await screen.findByRole("button", { name: "Retry original ad creation" });
    view.unmount();
    after = true;
    revision++;
    render(<PaidAdvertisingSettings />);
    fireEvent.change(await screen.findByLabelText("Open campaign draft"), {
      target: { value: campaignId },
    });
    const next = await screen.findByLabelText("New ad set");
    fireEvent.change(next, { target: { value: "Next set" } });
    fireEvent.click(
      await screen.findByRole("button", { name: "Check original ad creation" }),
    );
    if (mode === "committed archived") {
      await screen.findByText(/Ad creation verified/);
    } else {
      await screen.findByText(
        /Verify the re-entered original details before checking retirement/,
      );
      expect(screen.getByRole("button", { name: "Add ad set" })).toHaveProperty(
        "disabled",
        true,
      );
      expect(screen.queryByLabelText("New ad")).toBeTruthy();
      for (const [label, value] of [
        ["New ad", "Workspace A ad"],
        ["Copy", "Workspace A private copy"],
        ["Destination URL", "https://workspace-a.example/private"],
        ["Original image ID", firstImage.id],
        ["Original image version", "1"],
      ]) {
        fireEvent.change(screen.getByLabelText(label), { target: { value } });
      }
      fireEvent.click(
        screen.getByRole("button", { name: "Verify original ad details" }),
      );
      await screen.findByText(/Original details verified/);
      fireEvent.click(
        screen.getByRole("button", { name: "Check original ad creation" }),
      );
      fireEvent.click(
        await screen.findByRole("button", {
          name: "Retire stale ad creation request",
        }),
      );
    }
    await waitFor(() =>
      expect(screen.getByRole("button", { name: "Add ad set" })).toHaveProperty(
        "disabled",
        false,
      ),
    );
    expect(writes).toHaveLength(1);
    expect(sessionStorage.length).toBe(0);
  },
);

it.each([
  "large UTF-8",
  "ad limit",
  "ad set limit",
  "ad set large",
  "ad set uncertain refusal",
  "invalid",
  "unknown conflict",
  "unavailable",
  "uncertain refusal",
] as const)(
  "independent W07 distinguishes a definitive uncommitted child response for %s",
  async (mode) => {
    includeAdDrafts = true;
    installFetch();
    const normal = context.fetch.getMockImplementation(),
      writes: RequestInit[] = [];
    const isSet =
      mode === "ad set limit" ||
      mode === "ad set large" ||
      mode === "ad set uncertain refusal";
    const target = isSet ? "/ad-sets" : "/ads";
    context.fetch.mockImplementation(
      async (input: RequestInfo | URL, init: RequestInit = {}) => {
        if (String(input).endsWith(target)) {
          if (init.method !== "POST")
            return apiError("NOT_FOUND", "No receipt", 404);
          writes.push(init);
          if (
            (mode === "uncertain refusal" ||
              mode === "ad set uncertain refusal") &&
            writes.length === 1
          )
            throw TypeError("Lost reply");
          if (
            mode === "large UTF-8" ||
            mode === "uncertain refusal" ||
            mode === "ad set large" ||
            mode === "ad set uncertain refusal"
          )
            return apiError("VALIDATION_ERROR", "Request is too large.", 413);
          if (mode === "ad limit")
            return apiError(
              "CONFLICT",
              "The ad set or campaign has reached its supported ad limit.",
              409,
            );
          if (mode === "ad set limit")
            return apiError(
              "CONFLICT",
              "A campaign can contain at most 100 ad sets.",
              409,
            );
          if (mode === "invalid")
            return apiError(
              "VALIDATION_ERROR",
              "Check the highlighted fields.",
              400,
            );
          if (mode === "unknown conflict")
            return apiError("CONFLICT", "Unknown conflict", 409);
          return apiError("PROVIDER_UNAVAILABLE", "Unknown outcome", 503);
        }
        return normal?.(input, init);
      },
    );
    render(<PaidAdvertisingSettings />);
    await openAdDraft();
    enterPrivateAdDraft();
    fireEvent.change(screen.getByLabelText("Ready image"), {
      target: { value: firstImage.id },
    });
    if (mode === "large UTF-8")
      fireEvent.change(screen.getByLabelText("Copy"), {
        target: { value: "雪".repeat(6000) },
      });
    const submit = isSet ? "Add ad set" : "Save ad draft";
    fireEvent.click(screen.getByRole("button", { name: submit }));
    await waitFor(() =>
      expect(writes.length === 1 || !!screen.queryByText(/too large/i)).toBe(
        true,
      ),
    );
    if (mode === "large UTF-8" && writes.length === 1) {
      expect(
        new TextEncoder().encode(String(writes[0].body)).length,
      ).toBeGreaterThan(16384);
    }
    if (mode === "uncertain refusal" || mode === "ad set uncertain refusal") {
      fireEvent.click(
        await screen.findByRole("button", {
          name: isSet
            ? "Retry original ad set creation"
            : "Retry original ad creation",
        }),
      );
      await waitFor(() => expect(writes.length).toBe(2));
    }
    const checkName = isSet
      ? "Check original ad set creation"
      : "Check original ad creation";
    if (screen.queryByRole("button", { name: checkName })) {
      const check = screen.getByRole("button", { name: checkName });
      await waitFor(() => expect(check).toHaveProperty("disabled", false));
      fireEvent.click(check);
      await screen.findByText(/No creation receipt was found/);
      await waitFor(() => expect(check).toHaveProperty("disabled", false));
      expect(screen.queryByText(/Retire stale/)).toBeNull();
    }
    fireEvent.change(screen.getByLabelText("Copy"), {
      target: { value: "Corrected short text" },
    });
    if (
      [
        "unknown conflict",
        "unavailable",
        "uncertain refusal",
        "ad set uncertain refusal",
      ].includes(mode)
    ) {
      expect(sessionStorage.length).toBe(1);
      expect(screen.getByRole("button", { name: "Add ad set" })).toHaveProperty(
        "disabled",
        true,
      );
      expect(
        screen.getByRole("button", { name: "Save ad draft" }),
      ).toHaveProperty("disabled", true);
    } else {
      const alternate = isSet ? "Save ad draft" : "Add ad set";
      expect(screen.getByRole("button", { name: alternate })).toHaveProperty(
        "disabled",
        false,
      );
      expect(sessionStorage.length).toBe(0);
    }
  },
);

it.each([
  "missing after verified POST",
  "different child after verified POST",
  "same after verified POST",
  "failed hierarchy after verified POST",
  "missing after verified POST remount",
  "different child after verified POST remount",
] as const)(
  "independent W07 keeps the original receipt authoritative for %s",
  async (mode) => {
    const remount = mode.endsWith(" remount");
    const outcome = mode.replace(" remount", "");
    includeAdDrafts = true;
    installFetch();
    const normal = context.fetch.getMockImplementation();
    let receipt: Record<string, unknown> | undefined,
      checking = false;
    let posts = 0,
      reads = 0;
    context.fetch.mockImplementation(
      async (input: RequestInfo | URL, init: RequestInit = {}) => {
        if (String(input).endsWith("/ad-sets")) {
          if (init.method === "POST") {
            posts++;
            const ack = childSuccess(init, "adset.create");
            receipt = (await ack.clone().json()).data.creationReceipt;
            return ack;
          }
          reads++;
          if (outcome === "missing after verified POST")
            return apiError("NOT_FOUND", "Resource not found", 404);
          if (outcome === "different child after verified POST") {
            const second = String(campaign().adSets[0].id);
            return envelope({ ...receipt, adSetId: second, childId: second });
          }
          return envelope(receipt);
        }
        if (receipt && String(input).endsWith(`/campaigns/${campaignId}`)) {
          if (!checking || outcome === "failed hierarchy after verified POST")
            throw TypeError("Current campaign unavailable");
        }
        return normal?.(input, init);
      },
    );
    const view = render(<PaidAdvertisingSettings />);
    await openAdDraft();
    fireEvent.change(screen.getByLabelText("New ad set"), {
      target: { value: "Acknowledged" },
    });
    fireEvent.click(screen.getByRole("button", { name: "Add ad set" }));
    await screen.findByText(/Creation is acknowledged/);
    checking = true;
    if (remount) {
      view.unmount();
      render(<PaidAdvertisingSettings />);
      await openAdDraft();
    }
    await act(async () => {
      fireEvent.click(
        screen.getByRole("button", { name: "Check original ad set creation" }),
      );
    });
    expect(posts).toBe(1);
    expect(reads).toBeGreaterThanOrEqual(1);
    expect(
      screen.queryByRole("button", { name: "Retry original ad set creation" }),
    ).toBeNull();
    if (outcome === "same after verified POST") {
      expect(sessionStorage.length).toBe(0);
      expect(screen.getByText(/Ad set creation verified/)).toBeTruthy();
    } else {
      expect(
        screen.queryByRole("button", {
          name: "Retire stale ad set creation request",
        }),
      ).toBeNull();
      expect(screen.queryByText(/Ad set creation verified/)).toBeNull();
      expect(sessionStorage.length).toBe(1);
    }
  },
);

it.each(["ad first", "set first"])(
  "independent W07 checks pending operations separately with %s",
  async (mode) => {
    includeAdDrafts = true;
    installFetch();
    const normal = context.fetch.getMockImplementation(),
      actorId = context.workspace.actor.id,
      workspaceId = context.workspace.selectedWorkspace.id;
    const parent = String(campaign().adSets[0].id);
    const digest = createHash("sha256")
      .update(
        JSON.stringify([
          "advertising.child-create-authority.v1",
          actorId,
          workspaceId,
          "session-a",
          "owner",
        ]),
      )
      .digest("hex");
    const reads: string[] = [];
    const setId = "eeeeeeee-4444-4444-8444-eeeeeeeeeeee",
      adId = "ffffffff-4444-4444-8444-ffffffffffff";
    const receipts = new Map<string, Record<string, unknown>>();
    revision = 9;
    savedChildSets = [
      {
        id: setId,
        campaignId,
        name: "Old set",
        ads: [],
        archivedAt: null,
        targeting: {},
        placements: {},
      },
    ];
    savedChildAds = [
      {
        id: adId,
        campaignId,
        adSetId: parent,
        name: "Old ad",
        archivedAt: null,
      },
    ];
    for (const operation of ["adset.create", "ad.create"] as const) {
      const set = operation === "adset.create";
      const key = "a-valid-shared-key123";
      const expectedRevision = set ? 6 : 7;
      const body: ChildCreateBody = set
        ? { expectedRevision, adSet: { name: "Old set" } }
        : { expectedRevision, ad: { name: "Old ad" } };
      const adSetId = set ? null : parent;
      const commandHash = createHash("sha256")
        .update(
          childCreateCommandText({
            operation,
            actorId,
            workspaceId,
            campaignId,
            adSetId,
            body,
          }),
        )
        .digest("hex");
      const scopeKey =
        "advertising.child-create.v1:" +
        digest +
        ":" +
        campaignId +
        ":" +
        operation;
      sessionStorage.setItem(
        scopeKey,
        JSON.stringify({
          version: 1,
          scopeDigest: digest,
          operation,
          campaignId,
          adSetId,
          requestKey: key,
          commandHash,
          expectedRevision,
        }),
      );
      receipts.set(operation, {
        protocol: "advertising.child-create.v1",
        operation,
        requestKey: key,
        commandHash,
        campaignId,
        adSetId: set ? setId : parent,
        childId: set ? setId : adId,
        campaignRevisionAfterCreate: expectedRevision + 1,
      });
    }
    context.fetch.mockImplementation(
      async (input: RequestInfo | URL, init: RequestInit = {}) => {
        const path = String(input);
        if (path.endsWith("/ad-sets") || path.endsWith("/ads")) {
          if (init.method === "POST") throw Error("unexpected");
          const operation = path.endsWith("/ad-sets")
            ? "adset.create"
            : "ad.create";
          reads.push(operation);
          return envelope(receipts.get(operation));
        }
        return normal?.(input, init);
      },
    );
    render(<PaidAdvertisingSettings />);
    await openAdDraft();
    enterPrivateAdDraft("Fresh");
    fireEvent.change(screen.getByLabelText("Ready image"), {
      target: { value: firstImage.id },
    });
    expect(reads).toEqual([]);
    const order = mode === "ad first" ? ["ad", "ad set"] : ["ad set", "ad"];
    for (const label of order) {
      expect(screen.getByRole("button", { name: "Add ad set" })).toHaveProperty(
        "disabled",
        true,
      );
      expect(
        screen.getByRole("button", { name: "Save ad draft" }),
      ).toHaveProperty("disabled", true);
      const check = screen.getByRole("button", {
        name: `Check original ${label} creation`,
      });
      await waitFor(() => expect(check).toHaveProperty("disabled", false));
      fireEvent.click(check);
      await waitFor(() =>
        expect(
          screen.queryByRole("button", {
            name: `Check original ${label} creation`,
          }),
        ).toBeNull(),
      );
      expect(sessionStorage.length).toBe(2 - reads.length);
      expect(screen.getByLabelText("Copy")).toHaveProperty(
        "value",
        "Fresh private copy",
      );
    }
    expect(reads).toEqual(
      order.map((label) => (label === "ad set" ? "adset.create" : "ad.create")),
    );
    await waitFor(() =>
      expect(
        screen.getByRole("button", { name: "Save ad draft" }),
      ).toHaveProperty("disabled", false),
    );
    expect(
      context.fetch.mock.calls.some(([, init]) => init?.method === "POST"),
    ).toBe(false);
  },
);

it.each([
  "warm storage",
  "cold storage",
  "denied then restored",
  "denied then malformed",
  "denied then wrong receipt",
  "denied then same",
  "denied then contradictory",
] as const)("recognizes an acknowledged marker after %s", async (mode) => {
  includeAdDrafts = true;
  installFetch();
  const normal = context.fetch.getMockImplementation();
  const writes: RequestInit[] = [];
  let receipt: Record<string, unknown> | undefined;
  let hierarchyOffline = true;
  let probes = 0;
  context.fetch.mockImplementation(
    async (input: RequestInfo | URL, init: RequestInit = {}) => {
      if (String(input).endsWith("/ad-sets")) {
        if (init.method === "POST") {
          writes.push(init);
          const result = childSuccess(init, "adset.create");
          receipt = (await result.clone().json()).data.creationReceipt;
          return result;
        }
        probes++;
        if (mode === "denied then same") return envelope(receipt);
        if (mode === "denied then contradictory") {
          const another = String(campaign().adSets[0].id);
          return envelope({ ...receipt, childId: another, adSetId: another });
        }
        return apiError("NOT_FOUND", "Not found", 404);
      }
      if (
        receipt &&
        hierarchyOffline &&
        String(input).endsWith(`/campaigns/${campaignId}`)
      )
        throw TypeError("Unreachable hierarchy");
      return normal?.(input, init);
    },
  );
  const first = render(<PaidAdvertisingSettings />);
  await openAdDraft();
  fireEvent.change(screen.getByLabelText("New ad set"), {
    target: { value: "Exact acknowledged name" },
  });
  fireEvent.click(screen.getByRole("button", { name: "Add ad set" }));
  await screen.findByText(/Creation is acknowledged/);
  expect(writes).toHaveLength(1);
  const key = sessionStorage.key(0) ?? "";
  const raw = sessionStorage.getItem(key) ?? "";
  expect(JSON.parse(raw).acknowledgedReceipt).toEqual(receipt);
  first.unmount();
  if (mode !== "warm storage") clearChildCreatePageMetadata();
  hierarchyOffline = false;
  const original = Storage.prototype.getItem;
  const unavailable = mode.startsWith("denied");
  const get = vi
    .spyOn(Storage.prototype, "getItem")
    .mockImplementation(function (this: Storage, name) {
      if (unavailable && name === key) throw Error("Temporarily blocked");
      return original.call(this, name);
    });
  try {
    render(<PaidAdvertisingSettings />);
    await openAdDraft();
  } finally {
    get.mockRestore();
  }
  fireEvent.change(screen.getByLabelText("New ad set"), {
    target: { value: "Exact acknowledged name" },
  });
  if (unavailable) {
    if (mode === "denied then malformed")
      sessionStorage.setItem(key, "not-json");
    if (mode === "denied then wrong receipt")
      sessionStorage.setItem(
        key,
        JSON.stringify({
          ...JSON.parse(raw),
          acknowledgedReceipt: {
            ...receipt,
            requestKey: "wrong-request-key-123",
          },
        }),
      );
    const add = screen.getByRole("button", { name: "Add ad set" });
    if (!add.hasAttribute("disabled")) fireEvent.click(add);
    if (
      mode === "denied then malformed" ||
      mode === "denied then wrong receipt"
    ) {
      await screen.findByText(/cannot be verified/);
      expect(screen.getByRole("button", { name: "Add ad set" })).toHaveProperty(
        "disabled",
        true,
      );
      expect(writes).toHaveLength(1);
      expect(sessionStorage.getItem(key)).not.toBe(raw);
      return;
    }
  }
  const check = await screen.findByRole("button", {
    name: "Check original ad set creation",
  });
  const verify = screen.queryByRole("button", {
    name: "Verify original ad set details",
  });
  if (verify) {
    fireEvent.click(verify);
    await screen.findByText(/Original details verified/);
  }
  const retry = !!screen.queryByRole("button", {
    name: "Retry original ad set creation",
  });
  await act(async () => {
    fireEvent.click(check);
  });
  expect(writes).toHaveLength(1);
  const retired = !!screen.queryByRole("button", {
    name: "Retire stale ad set creation request",
  });
  const verified = !!screen.queryByText(/Ad set creation verified/);
  expect({
    retry,
    retired,
    verified,
    probes,
    retained: sessionStorage.getItem(key) === raw,
  }).toEqual({
    retry: false,
    retired: false,
    verified: mode === "denied then same",
    probes: 1,
    retained: mode !== "denied then same",
  });
});

it.each([
  "read during refusal",
  "remove during refusal",
  "available",
  "write initially denied",
  "changed marker",
  "replacement after blocked removal",
  "remount after blocked removal",
] as const)(
  "clears a typed oversize refusal when storage is %s",
  async (mode) => {
    includeAdDrafts = true;
    installFetch();
    const normal = context.fetch.getMockImplementation(),
      posts: RequestInit[] = [];
    let interrupted = false,
      changed = "";
    const oldRead = Storage.prototype.getItem;
    const oldWrite = Storage.prototype.setItem;
    const oldRemove = Storage.prototype.removeItem;
    vi.spyOn(Storage.prototype, "getItem").mockImplementation(function (
      this: Storage,
      key,
    ) {
      if (
        interrupted &&
        mode === "read during refusal" &&
        key.startsWith("advertising.child-create.")
      )
        throw Error("transient failure");
      return oldRead.call(this, key);
    });
    vi.spyOn(Storage.prototype, "removeItem").mockImplementation(function (
      this: Storage,
      key,
    ) {
      if (
        interrupted &&
        (mode === "remove during refusal" ||
          mode.endsWith("blocked removal")) &&
        key.startsWith("advertising.child-create.")
      )
        throw Error("transient failure");
      return oldRemove.call(this, key);
    });
    vi.spyOn(Storage.prototype, "setItem").mockImplementation(function (
      this: Storage,
      key,
      value,
    ) {
      if (
        posts.length === 0 &&
        mode === "write initially denied" &&
        key.startsWith("advertising.child-create.")
      )
        throw Error("write denied");
      return oldWrite.call(this, key, value);
    });
    try {
      context.fetch.mockImplementation(
        async (input: RequestInfo | URL, init: RequestInit = {}) => {
          if (String(input).endsWith("/ads")) {
            if (init.method !== "POST")
              return apiError("NOT_FOUND", "Missing receipt", 404);
            posts.push(init);
            if (posts.length === 1) {
              if (mode === "changed marker") {
                const k = sessionStorage.key(0) ?? "";
                changed = JSON.stringify({
                  ...JSON.parse(sessionStorage.getItem(k) ?? "{}"),
                  requestKey: "different-request-key123",
                });
                sessionStorage.setItem(k, changed);
              }
              interrupted = true;
              return apiError("VALIDATION_ERROR", "Request is too large.", 413);
            }
            return childSuccess(init, "ad.create");
          }
          return normal?.(input, init);
        },
      );
      const initial = render(<PaidAdvertisingSettings />);
      await openAdDraft();
      enterPrivateAdDraft();
      fireEvent.change(screen.getByLabelText("Ready image"), {
        target: { value: firstImage.id },
      });
      fireEvent.change(screen.getByLabelText("Copy"), {
        target: { value: "雪".repeat(6000) },
      });
      fireEvent.click(screen.getByRole("button", { name: "Save ad draft" }));
      await screen.findByText(/Request is too large/);
      interrupted = false;
      if (mode === "replacement after blocked removal") {
        const k = sessionStorage.key(0) ?? "";
        changed = JSON.stringify({
          ...JSON.parse(sessionStorage.getItem(k) ?? "{}"),
          requestKey: "new-request-after-failure",
        });
        sessionStorage.setItem(k, changed);
      }
      if (mode === "remount after blocked removal") {
        initial.unmount();
        render(<PaidAdvertisingSettings />);
        await openAdDraft();
        enterPrivateAdDraft();
        fireEvent.change(screen.getByLabelText("Ready image"), {
          target: { value: firstImage.id },
        });
      }
      expect(posts).toHaveLength(1);
      expect(
        new TextEncoder().encode(String(posts[0].body)).length,
      ).toBeGreaterThan(16384);
      fireEvent.change(screen.getByLabelText("Copy"), {
        target: { value: "Short corrected copy" },
      });
      fireEvent.click(screen.getByRole("button", { name: "Save ad draft" }));
      if (
        mode === "changed marker" ||
        mode === "replacement after blocked removal"
      ) {
        if (mode === "replacement after blocked removal")
          await screen.findByText(/Another creation request is retained/);
        expect(posts).toHaveLength(1);
        expect(sessionStorage.getItem(sessionStorage.key(0) ?? "")).toBe(
          changed,
        );
        return;
      }
      await waitFor(() =>
        expect(
          posts.length === 2 ||
            !!screen.queryByText(/Another creation request is retained/),
        ).toBe(true),
      );
      const check = screen.queryByRole("button", {
        name: "Check original ad creation",
      });
      if (check && posts.length === 1) {
        fireEvent.click(check);
        await screen.findByText(/No creation receipt was found/);
        expect(screen.queryByText(/Retire stale/)).toBeNull();
      }
      expect({
        posts: posts.length,
        blockedByPriorRefusal: posts.length === 1 && !!check,
      }).toEqual({ posts: 2, blockedByPriorRefusal: false });
      expect(JSON.parse(String(posts[1].body)).ad.message).toBe(
        "Short corrected copy",
      );
      expect(new Headers(posts[1].headers).get("Idempotency-Key")).not.toBe(
        new Headers(posts[0].headers).get("Idempotency-Key"),
      );
      await screen.findByText(/Ad creation verified/);
    } finally {
      vi.restoreAllMocks();
    }
  },
);
