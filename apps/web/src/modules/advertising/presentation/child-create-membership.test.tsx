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
import { clearChildCreatePageMetadata } from "./child-create-recovery";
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
  clearChildCreatePageMetadata();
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

it.each([
  "same focus",
  "same online",
  "changed workspace",
  "changed actor",
  "changed role",
  "denied storage",
  "membership removed",
] as const)(
  "independent W07 real authority held response on %s",
  async (mode) => {
    vi.stubGlobal("crypto", webcrypto);
    const other = "eeeeeeee-1111-4111-8111-eeeeeeeeeeee";
    let changed = false,
      boot = 0,
      release: () => void = () => {},
      writes = 0,
      reads = 0;
    let receipt: Record<string, unknown> | undefined;
    const originalGet = Storage.prototype.getItem;
    const originalSet = Storage.prototype.setItem;
    const root = `/api/advertising/${workspaceId}`;
    const address = `${root}/campaigns/${campaignId}`;
    const keyName = (key: string) =>
      key.startsWith("advertising.child-create.");
    if (mode === "denied storage") {
      vi.spyOn(Storage.prototype, "getItem").mockImplementation(function (
        this: Storage,
        key,
      ) {
        if (keyName(key)) throw Error("Blocked storage");
        return originalGet.call(this, key);
      });
      vi.spyOn(Storage.prototype, "setItem").mockImplementation(function (
        this: Storage,
        key,
        value,
      ) {
        if (keyName(key)) throw Error("Blocked storage");
        return originalSet.call(this, key, value);
      });
    }
    try {
      vi.stubGlobal(
        "fetch",
        vi.fn(async (url: string, init: RequestInit = {}) => {
          const path = new URL(url, "https://example.invalid").pathname;
          const workspace =
            changed && mode === "changed workspace" ? other : workspaceId;
          if (path === "/api/identity/bootstrap") {
            boot++;
            const removed = changed && mode === "membership removed";
            return success({
              actor: {
                id: changed && mode === "changed actor" ? other : actorId,
                displayName: "Owner",
                email: null,
                imageUrl: null,
                region: null,
                timezone: "UTC",
              },
              workspaces: removed
                ? []
                : [
                    {
                      id: workspace,
                      name: "Current",
                      role:
                        changed && mode === "changed role" ? "member" : "owner",
                      joinedAt: "2026-01-01T00:00:00.000Z",
                    },
                  ],
              selectedWorkspaceId: removed ? null : workspace,
              nextWorkspaceCursor: null,
              preferenceVersion: 1,
            });
          }
          const parent = {
            id: campaignId,
            name: "Offline draft",
            lifecycle: "draft",
            objective: null,
            accountId: null,
            amountMinor: null,
            currency: null,
            activationState: "unavailable",
            revision: receipt ? 7 : 6,
            intentGeneration: 1,
            cancellationState: "none",
            account: null,
            budgetMode: null,
            displayTimezone: "UTC",
            startsAt: null,
            endsAt: null,
            adSets: receipt
              ? [
                  {
                    id: other,
                    archivedAt: null,
                    name: "Submitted",
                    targeting: {},
                    placements: {},
                    ads: [],
                  },
                ]
              : [],
          };
          if (path === `${address}/ad-sets`) {
            if (init.method === "POST") {
              writes++;
              const markerKey = Array.from(
                { length: sessionStorage.length },
                (_, i) => sessionStorage.key(i) ?? "",
              ).find(keyName);
              if (markerKey) {
                const marker = JSON.parse(
                  sessionStorage.getItem(markerKey) ?? "{}",
                );
                receipt = {
                  protocol: "advertising.child-create.v1",
                  operation: marker.operation,
                  requestKey: marker.requestKey,
                  commandHash: marker.commandHash,
                  childId: other,
                  campaignId,
                  adSetId: other,
                  campaignRevisionAfterCreate: 7,
                };
              }
              await new Promise<void>((r) => {
                release = r;
              });
              throw Error("lost response");
            }
            reads++;
            return receipt ? success(receipt) : refused();
          }
          if (path.endsWith("/campaigns")) return success([parent]);
          if (path.endsWith(`/campaigns/${campaignId}`)) return success(parent);
          if (path.endsWith("/creative-assets")) return success([]);
          if (path.includes("/connections/meta"))
            return success({
              items: [],
              nextCursor: null,
              configuration: "configured",
            });
          throw Error("Unexpected path");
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
      const first = await screen.findByLabelText("New ad set");
      fireEvent.change(first, { target: { value: "Submitted" } });
      await waitFor(() =>
        expect(
          screen.getByRole("button", { name: "Add ad set" }),
        ).toHaveProperty("disabled", false),
      );
      fireEvent.click(screen.getByRole("button", { name: "Add ad set" }));
      await waitFor(() => expect(writes).toBe(1));
      fireEvent.change(first, { target: { value: "Later staged draft" } });
      changed = true;
      const before = boot;
      fireEvent(window, new Event(mode === "same online" ? "online" : "focus"));
      await waitFor(() => expect(boot).toBeGreaterThan(before));
      release();
      if (mode === "membership removed") {
        await screen.findByText("Membership removed");
      } else {
        const select = await screen.findByLabelText("Open campaign draft");
        fireEvent.change(select, { target: { value: campaignId } });
        const next = await screen.findByLabelText("New ad set");
        await waitFor(() =>
          expect(
            screen.queryByText(/Checking (ad set|ad) creation recovery/),
          ).toBeNull(),
        );
        fireEvent.change(next, { target: { value: "Unrelated new draft" } });
        if (mode.startsWith("same ")) {
          expect(
            screen.queryByRole("button", {
              name: "Retry original ad set creation",
            }),
          ).toBeNull();
          expect(reads).toBe(0);
          fireEvent.click(
            screen.getByRole("button", {
              name: "Check original ad set creation",
            }),
          );
          await screen.findByText(/Ad set creation verified/);
          expect(reads).toBe(1);
          expect(screen.getByLabelText("New ad set")).toHaveProperty(
            "value",
            "Unrelated new draft",
          );
        } else if (mode === "denied storage") {
          expect(
            screen.getByRole("button", { name: "Add ad set" }),
          ).toHaveProperty("disabled", true);
        } else {
          expect(
            screen.queryByRole("button", {
              name: "Check original ad set creation",
            }),
          ).toBeNull();
          expect(
            screen.queryByRole("button", {
              name: "Retry original ad set creation",
            }),
          ).toBeNull();
        }
      }
      expect(writes).toBe(1);
      if (!mode.startsWith("same ")) expect(reads).toBe(0);
    } finally {
      vi.restoreAllMocks();
    }
  },
);

it.each([
  "write denied",
  "stored",
  "marker removed",
  "cold removed",
  "warm denied",
  "restored removed",
  "restored denied",
  "restored stable",
] as const)(
  "reads a committed ad set after focus with storage %s",
  async (mode) => {
    vi.stubGlobal("crypto", webcrypto);
    const other = "eeeeeeee-1111-4111-8111-eeeeeeeeeeee";
    let boot = 0,
      writes = 0,
      reads = 0;
    const attempts: Array<{ key: string | null; revision: number }> = [];
    let receipt: Record<string, unknown> | undefined;

    const originalSet = Storage.prototype.setItem;
    const root = `/api/advertising/${workspaceId}`;
    const address = `${root}/campaigns/${campaignId}`;
    const keyName = (key: string) =>
      key.startsWith("advertising.child-create.");
    const originalGet = Storage.prototype.getItem;
    let denyRead = false;
    vi.spyOn(Storage.prototype, "getItem").mockImplementation(function (
      this: Storage,
      key,
    ) {
      if (denyRead && keyName(key)) throw Error("Temporarily blocked");
      return originalGet.call(this, key);
    });
    if (mode === "write denied") {
      vi.spyOn(Storage.prototype, "setItem").mockImplementation(function (
        this: Storage,
        key,
        value,
      ) {
        if (keyName(key)) throw Error("Blocked storage");
        return originalSet.call(this, key, value);
      });
    }
    try {
      vi.stubGlobal(
        "fetch",
        vi.fn(async (url: string, init: RequestInit = {}) => {
          const path = new URL(url, "https://example.invalid").pathname;
          const workspace = workspaceId;
          if (path === "/api/identity/bootstrap") {
            boot++;
            const removed = false;
            return success({
              actor: {
                id: actorId,
                displayName: "Owner",
                email: null,
                imageUrl: null,
                region: null,
                timezone: "UTC",
              },
              workspaces: removed
                ? []
                : [
                    {
                      id: workspace,
                      name: "Current",
                      role: "owner",
                      joinedAt: "2026-01-01T00:00:00.000Z",
                    },
                  ],
              selectedWorkspaceId: removed ? null : workspace,
              nextWorkspaceCursor: null,
              preferenceVersion: 1,
            });
          }
          const parent = {
            id: campaignId,
            name: "Offline draft",
            lifecycle: "draft",
            objective: null,
            accountId: null,
            amountMinor: null,
            currency: null,
            activationState: "unavailable",
            revision: receipt ? 7 : 6,
            intentGeneration: 1,
            cancellationState: "none",
            account: null,
            budgetMode: null,
            displayTimezone: "UTC",
            startsAt: null,
            endsAt: null,
            adSets: receipt
              ? [
                  {
                    id: other,
                    archivedAt: null,
                    name: "Submitted",
                    targeting: {},
                    placements: {},
                    ads: [],
                  },
                ]
              : [],
          };
          if (path === `${address}/ad-sets`) {
            if (init.method === "POST") {
              writes++;
              const requestKey = new Headers(init.headers).get(
                "Idempotency-Key",
              );
              const parsed = JSON.parse(String(init.body));
              attempts.push({
                key: requestKey,
                revision: parsed.expectedRevision,
              });
              const { childCreateCommandText } = await import(
                "../application/child-create-contract"
              );
              const command = childCreateCommandText({
                operation: "adset.create",
                workspaceId,
                actorId,
                campaignId,
                adSetId: null,
                body: parsed,
              });
              const commandHash = Array.from(
                new Uint8Array(
                  await webcrypto.subtle.digest(
                    "SHA-256",
                    new TextEncoder().encode(command),
                  ),
                ),
                (v) => v.toString(16).padStart(2, "0"),
              ).join("");
              receipt = {
                protocol: "advertising.child-create.v1",
                operation: "adset.create",
                requestKey,
                commandHash,
                childId: other,
                campaignId,
                adSetId: other,
                campaignRevisionAfterCreate: parsed.expectedRevision + 1,
              };
              throw Error("lost response");
            }
            reads++;
            return receipt ? success(receipt) : refused();
          }
          if (path.endsWith("/campaigns")) return success([parent]);
          if (path.endsWith(`/campaigns/${campaignId}`)) return success(parent);
          if (path.endsWith("/creative-assets")) return success([]);
          if (path.includes("/connections/meta"))
            return success({
              items: [],
              nextCursor: null,
              configuration: "configured",
            });
          throw Error("Unexpected path");
        }),
      );
      const firstMount = render(
        <WorkspaceProvider>
          <Route />
        </WorkspaceProvider>,
      );
      fireEvent.change(await screen.findByLabelText("Open campaign draft"), {
        target: { value: campaignId },
      });
      const first = await screen.findByLabelText("New ad set");
      fireEvent.change(first, { target: { value: "Submitted" } });
      await waitFor(() =>
        expect(
          screen.getByRole("button", { name: "Add ad set" }),
        ).toHaveProperty("disabled", false),
      );
      fireEvent.click(screen.getByRole("button", { name: "Add ad set" }));
      await waitFor(() => expect(writes).toBe(1));
      await screen.findByRole("button", {
        name: "Retry original ad set creation",
      });
      expect(receipt).toBeTruthy();
      if (mode === "write denied") expect(sessionStorage.length).toBe(0);
      if (mode !== "write denied") {
        const key = sessionStorage.key(0) ?? "";
        expect(keyName(key)).toBe(true);
        if (mode.startsWith("restored") || mode === "cold removed") {
          firstMount.unmount();
          clearChildCreatePageMetadata();
          denyRead = mode.startsWith("restored");
          render(
            <WorkspaceProvider>
              <Route />
            </WorkspaceProvider>,
          );
          fireEvent.change(
            await screen.findByLabelText("Open campaign draft"),
            {
              target: { value: campaignId },
            },
          );
          await screen.findByLabelText("New ad set");
          await waitFor(() =>
            expect(
              screen.queryByText(/Checking (ad set|ad) creation recovery/),
            ).toBeNull(),
          );
          denyRead = false;
          fireEvent.change(screen.getByLabelText("New ad set"), {
            target: { value: "Submitted" },
          });
          if (mode.startsWith("restored")) {
            fireEvent.click(screen.getByRole("button", { name: "Add ad set" }));
          }
          await screen.findByRole("button", {
            name: "Check original ad set creation",
          });
          expect(writes).toBe(1);
        }
        if (mode.endsWith("removed")) {
          sessionStorage.removeItem(key);
          expect(sessionStorage.getItem(key)).toBeNull();
        }
        denyRead = mode.endsWith("denied");
      }
      const before = boot;
      fireEvent(window, new Event("focus"));
      await waitFor(() => expect(boot).toBeGreaterThan(before));
      const select = await screen.findByLabelText("Open campaign draft");
      fireEvent.change(select, { target: { value: campaignId } });
      const next = await screen.findByLabelText("New ad set");
      await waitFor(() =>
        expect(
          screen.queryByText(/Checking (ad set|ad) creation recovery/),
        ).toBeNull(),
      );
      fireEvent.change(next, { target: { value: "Submitted" } });
      expect(reads).toBe(0);
      const add = screen.getByRole("button", { name: "Add ad set" });
      fireEvent.click(add);
      await waitFor(
        () =>
          expect(
            screen.getByRole("button", {
              name: "Check original ad set creation",
            }),
          ).toHaveProperty("disabled", false),
        { timeout: 1500 },
      );
      expect({
        writes,
        distinctKeys: new Set(attempts.map((row) => row.key)).size,
        revisions: attempts.map((row) => row.revision),
      }).toEqual({ writes: 1, distinctKeys: 1, revisions: [6] });
      expect(screen.getByRole("button", { name: "Add ad set" })).toHaveProperty(
        "disabled",
        true,
      );
      fireEvent.click(
        screen.getByRole("button", { name: "Check original ad set creation" }),
      );
      await screen.findByText(/Ad set creation verified/);
      expect(reads).toBe(1);
      expect(screen.getByLabelText("New ad set")).toHaveProperty(
        "value",
        "Submitted",
      );
    } finally {
      vi.restoreAllMocks();
    }
  },
);
