// @vitest-environment jsdom

import {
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
const campaignId = "campaign-a";
const oldAccount = {
  id: "account-old",
  connectionId: "connection-old",
  name: "Old account",
  currency: "USD",
  timezone: "UTC",
  state: "disconnected",
  revision: 2,
  verifiedAt: "2026-01-01T00:00:00.000Z",
};
const newAccount = {
  id: "account-new",
  connectionId: "connection-new",
  name: "New account",
  currency: "EUR",
  timezone: "Europe/Paris",
  state: "connected",
  revision: 1,
  verifiedAt: "2026-10-01T00:00:00.000Z",
};
let accountId = oldAccount.id;
let revision = 6;
const campaign = () => ({
  id: campaignId,
  name: "Draft",
  objective: null,
  lifecycle: "draft",
  revision,
  accountId,
  amountMinor: "2500",
  currency: "USD",
  activationState: "unavailable",
  adSets: [],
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
function page(items: unknown[]) {
  return { items, nextCursor: null, configuration: "configured" };
}
function installFetch() {
  context.fetch.mockImplementation(
    async (input: RequestInfo | URL, init: RequestInit = {}) => {
      const url = new URL(String(input), window.location.origin);
      let data: unknown = {};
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
        ];
      else if (url.pathname.endsWith("/creative-assets")) data = [];
      else if (url.pathname.endsWith("/connections/meta/pending"))
        data = page([]);
      else if (url.pathname.endsWith("/connections/meta"))
        data = page(
          url.searchParams.get("kind") === "accounts"
            ? [oldAccount, newAccount]
            : [
                {
                  id: "connection-old",
                  state: "disconnected",
                  revision: 1,
                  verifiedAt: null,
                  readiness: "not_connected",
                  reason: null,
                  accountCount: 1,
                },
                {
                  id: "connection-new",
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
        url.pathname.endsWith(`/campaigns/${campaignId}`) &&
        init.method === "PUT"
      ) {
        const body = JSON.parse(String(init.body));
        accountId = body.campaign.accountId;
        revision++;
        data = { ...campaign(), revision };
      } else if (url.pathname.endsWith(`/campaigns/${campaignId}`))
        data = campaign();
      return envelope(data);
    },
  );
  vi.stubGlobal("fetch", context.fetch);
}

beforeEach(() => {
  accountId = oldAccount.id;
  revision = 6;
  context.workspace = {
    actor: { id: "actor-a" },
    generation: 1,
    selectedWorkspace: { id: "workspace-a", role: "owner" },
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
});
