// @vitest-environment jsdom
import { webcrypto } from "node:crypto";
import {
  cleanup,
  fireEvent,
  render,
  screen,
  waitFor,
} from "@testing-library/react";
import { afterEach, expect, it, vi } from "vitest";
import {
  useWorkspace,
  WorkspaceProvider,
} from "@/components/providers/workspace-provider";
import { PaidAdvertisingSettings } from "./paid-advertising-settings";

vi.mock("@clerk/nextjs", () => ({
  useAuth: () => ({
    isLoaded: true,
    isSignedIn: true,
    userId: "subject-a",
    sessionId: "session-a",
  }),
  useClerk: () => ({ signOut: vi.fn() }),
}));

const workspaceId = "11111111-1111-4111-8111-111111111111";
const actorId = "22222222-2222-4222-8222-222222222222";
const campaignId = "33333333-3333-4333-8333-333333333333";
function Route() {
  const state = useWorkspace();
  if (state.status !== "ready") return <p>Checking membership</p>;
  return state.selectedWorkspace ? (
    <PaidAdvertisingSettings key={state.generation} />
  ) : (
    <p>Membership removed</p>
  );
}
function success(data: unknown) {
  return new Response(JSON.stringify({ data }), {
    headers: { "content-type": "application/json" },
  });
}
function refused() {
  return new Response(
    JSON.stringify({ error: { code: "NOT_FOUND", message: "Unavailable" } }),
    { status: 404, headers: { "content-type": "application/json" } },
  );
}

afterEach(() => {
  cleanup();
  sessionStorage.clear();
  vi.unstubAllGlobals();
});

it.each(["unchanged", "advanced", "removed"] as const)(
  "rechecks membership on a missing child receipt with %s access or revision",
  async (change) => {
    vi.stubGlobal("crypto", webcrypto);
    const root = `/api/advertising/${workspaceId}`;
    const draftPath = `${root}/campaigns/${campaignId}`;
    const writes: RequestInit[] = [];
    const reads: string[] = [];
    const lookups: {
      query: string;
      key: string | null;
      method: string;
      body: unknown;
    }[] = [];
    let checking = false;
    let bootstrapCount = 0;
    vi.stubGlobal(
      "fetch",
      vi.fn(async (url: string, init: RequestInit = {}) => {
        const { pathname, search } = new URL(url, "https://example.invalid");
        if (pathname === "/api/identity/bootstrap") {
          bootstrapCount++;
          const present = !checking || change !== "removed";
          return success({
            actor: {
              id: actorId,
              displayName: "Owner",
              imageUrl: null,
              email: null,
              timezone: "UTC",
              region: null,
            },
            workspaces: present
              ? [
                  {
                    id: workspaceId,
                    name: "Current",
                    role: "owner",
                    joinedAt: "2026-01-01T00:00:00.000Z",
                  },
                ]
              : [],
            selectedWorkspaceId: present ? workspaceId : null,
            preferenceVersion: 1,
            nextWorkspaceCursor: null,
          });
        }
        const campaign = {
          id: campaignId,
          name: "Offline draft",
          lifecycle: "draft",
          objective: null,
          accountId: null,
          amountMinor: null,
          currency: null,
          activationState: "unavailable",
          revision: checking && change === "advanced" ? 7 : 6,
          intentGeneration: 1,
          cancellationState: "none",
          adSets: [],
          account: null,
          budgetMode: null,
          displayTimezone: "UTC",
          startsAt: null,
          endsAt: null,
        };
        if (pathname === `${draftPath}/ad-sets`) {
          if (init.method === "POST") {
            writes.push(init);
            throw new TypeError("No creation reply");
          }
          reads.push("receipt");
          lookups.push({
            query: search,
            key: new Headers(init.headers).get("Idempotency-Key"),
            method: init.method ?? "GET",
            body: init.body ?? null,
          });
          return refused();
        }
        if (pathname === `${root}/campaigns`) return success([campaign]);
        if (pathname === draftPath) {
          if (checking) reads.push("current");
          return change === "removed" && checking
            ? refused()
            : success(campaign);
        }
        if (pathname === `${root}/creative-assets`) return success([]);
        if (pathname.startsWith(`${root}/connections/meta`))
          return success({
            items: [],
            nextCursor: null,
            configuration: "configured",
          });
        throw Error(`Unexpected request ${pathname}`);
      }),
    );
    render(
      <WorkspaceProvider>
        <Route />
      </WorkspaceProvider>,
    );
    fireEvent.change(await screen.findByLabelText("Open campaign draft"), {
      target: { value: campaignId },
    });
    const name = await screen.findByLabelText("New ad set");
    await waitFor(() =>
      expect(
        screen.queryByText(/Checking (ad set|ad) creation recovery/),
      ).toBeNull(),
    );
    fireEvent.change(name, { target: { value: "First draft" } });
    fireEvent.change(screen.getByLabelText("Country code"), {
      target: { value: "AU" },
    });
    fireEvent.click(screen.getByRole("button", { name: "Add ad set" }));
    const check = await screen.findByRole("button", {
      name: "Check original ad set creation",
    });
    expect(writes).toHaveLength(1);
    expect(new Headers(writes[0].headers).get("Idempotency-Key")).toBeTruthy();
    fireEvent.change(name, { target: { value: "Later edit" } });
    checking = true;
    fireEvent.click(check);
    await waitFor(() => expect(bootstrapCount).toBeGreaterThan(1));
    if (change === "removed") {
      await screen.findByText("Membership removed");
      expect(screen.queryByDisplayValue("Later edit")).toBeNull();
      expect(
        screen.queryByRole("button", {
          name: "Retry original ad set creation",
        }),
      ).toBeNull();
    } else {
      if (change === "advanced") {
        await screen.findByRole("button", {
          name: "Retire stale ad set creation request",
        });
        expect(reads).toEqual(["receipt", "current", "receipt"]);
      } else {
        await screen.findByText(/No creation receipt was found/);
        await waitFor(() =>
          expect(
            screen.getByRole("button", {
              name: "Retry original ad set creation",
            }),
          ).toHaveProperty("disabled", false),
        );
        expect(
          screen.queryByRole("button", {
            name: "Retire stale ad set creation request",
          }),
        ).toBeNull();
      }
      expect(screen.getByLabelText("New ad set")).toHaveProperty(
        "value",
        "Later edit",
      );
      expect(screen.getByRole("button", { name: "Add ad set" })).toHaveProperty(
        "disabled",
        true,
      );
    }
    expect(lookups.length).toBe(change === "advanced" ? 2 : 1);
    for (const lookup of lookups) {
      expect(lookup).toEqual({
        query: "",
        key: new Headers(writes[0].headers).get("Idempotency-Key"),
        method: "GET",
        body: null,
      });
    }
    expect(writes).toHaveLength(1);
  },
);
