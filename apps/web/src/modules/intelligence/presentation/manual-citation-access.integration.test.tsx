// @vitest-environment jsdom
import {
  act,
  cleanup,
  fireEvent,
  render,
  screen,
  waitFor,
} from "@testing-library/react";
import { useState } from "react";
import { afterEach, expect, it, vi } from "vitest";
import {
  useWorkspace,
  WorkspaceProvider,
} from "@/components/providers/workspace-provider";
import { ManualEvidenceClient } from "./manual-evidence";
import { ManualExpiryScope } from "./manual-expiry";
import { ManualInsightsClient } from "./manual-insights";

vi.mock("@clerk/nextjs", () => ({
  useAuth: () => ({
    isLoaded: true,
    isSignedIn: true,
    userId: "clerk-a",
    sessionId: "s-a",
  }),
  useClerk: () => ({ signOut: async () => {} }),
}));
function Root() {
  const context = useWorkspace();
  if (
    context.status !== "ready" ||
    !context.actor ||
    !context.selectedWorkspace
  )
    return null;
  return (
    <Paired
      key={[
        context.actor.id,
        context.selectedWorkspace.id,
        context.generation,
      ].join(":")}
    />
  );
}
function Paired() {
  const [invalidation, setInv] = useState(0);
  return (
    <ManualExpiryScope>
      <ManualEvidenceClient invalidation={invalidation} />
      <ManualInsightsClient onRedacted={() => setInv((v) => v + 1)} />
    </ManualExpiryScope>
  );
}
const workspaceId = "aaaabbbb-1111-4111-8111-000000000001";
const actor = {
  id: "aaaabbbb-1111-4111-8111-000000000002",
  displayName: "Person",
  imageUrl: null,
  email: "local@example.test",
  timezone: "UTC",
  region: null,
};
const source = {
  id: "aaaabbbb-1111-4111-8111-000000000003",
  kind: "manual_customer",
  origin: "manual",
  sourceClass: "manual_review",
  current_revision: 3,
  version: 3,
  excerpt: "Visible before removal",
  reference_url: "https://example.test/source",
  captured_at: "2026-12-16T12:00:00.000Z",
  observed_at: null,
  provider: null,
  provider_version: null,
};
const saved = {
  id: "aaaabbbb-1111-4111-8111-000000000004",
  title: "Derived private title",
  kind: "customer",
  derivation: "manual",
  version: 1,
  status: "draft",
};
const click = (name: string) =>
  fireEvent.click(screen.getByRole("button", { name }));
afterEach(() => {
  cleanup();
  vi.unstubAllGlobals();
});
it.each([
  "404 unrelated",
  "404 cited",
  "403 now member",
  "403 unchanged role",
  "404 changed role",
  "404 rejoined",
  "503 temporary",
  "200 expired",
] as const)(
  "mounted picker respects actual access refresh and unrelated draft with %s",
  async (scenario) => {
    let checked = false,
      boots = 0,
      writes = 0;
    const response = (data: unknown) =>
      Response.json({ data, meta: { requestId: "local" } });
    vi.stubGlobal(
      "fetch",
      vi.fn(async (input: RequestInfo | URL, init?: RequestInit) => {
        const path = String(input);
        if (path === "/api/identity/bootstrap") {
          boots++;
          return response({
            actor,
            workspaces: [
              {
                id: workspaceId,
                role:
                  checked &&
                  (scenario === "403 now member" ||
                    scenario === "404 changed role")
                    ? "member"
                    : "owner",
                name: "Workspace",
                joinedAt:
                  checked && scenario === "404 rejoined"
                    ? "2026-12-01"
                    : "2026-01-01",
              },
            ],
            selectedWorkspaceId: workspaceId,
            preferenceVersion: 1,
            nextWorkspaceCursor: null,
          });
        }
        if (init?.method && init.method !== "GET") writes++;
        if (path.endsWith("/capabilities"))
          return response({ research: { privacy: true, manualTrends: true } });
        const hidden = checked && scenario !== "503 temporary";
        if (path.includes("/insights?"))
          return response({ items: hidden ? [] : [saved], nextCursor: null });
        if (path.includes("/evidence?view=manual&"))
          return response({ items: hidden ? [] : [source], nextCursor: null });
        if (path.endsWith("/evidence")) return response(hidden ? [] : [source]);
        if (path.endsWith("/evidence/" + source.id)) {
          checked = true;
          if (scenario === "200 expired")
            return response({
              ...source,
              excerpt: "",
              reference_url: null,
              expired: true,
            });
          const status = Number(scenario.slice(0, 3));
          return Response.json(
            {
              error: {
                code:
                  status === 404
                    ? "NOT_FOUND"
                    : status === 403
                      ? "FORBIDDEN"
                      : "PROVIDER_UNAVAILABLE",
                message: "Unavailable.",
                requestId: "local",
              },
            },
            { status },
          );
        }
        throw Error("Unhandled " + path);
      }),
    );
    render(
      <WorkspaceProvider>
        <Root />
      </WorkspaceProvider>,
    );
    await screen.findByText(saved.title);
    await screen.findByText(source.excerpt);
    await act(async () => click("Add customer insight"));
    const title = "Unsaved local insight";
    fireEvent.change(screen.getByLabelText("Insight title"), {
      target: { value: title },
    });
    if (scenario === "404 cited")
      fireEvent.click(screen.getByLabelText(/Visible before removal/));
    await act(async () => click("Browse manual customer history"));
    await act(async () => click("Review source"));
    expect(checked).toBe(true);
    await waitFor(() =>
      expect(
        screen.getByRole("button", { name: "Refresh insights" }),
      ).toBeTruthy(),
    );
    const retained = !!screen.queryByDisplayValue(title);
    const link = !!document.querySelector(
      'a[href="https://example.test/source"]',
    );
    const previous = !!screen.queryByText(saved.title);
    expect(boots).toBe(scenario.startsWith("4") ? 2 : 1);
    expect(writes).toBe(0);
    if (scenario !== "503 temporary") {
      expect(link).toBe(false);
      expect(previous).toBe(false);
      expect(screen.queryByText(source.excerpt)).toBeNull();
    }
    expect(retained).toBe(
      ["404 unrelated", "200 expired", "503 temporary"].includes(scenario),
    );
  },
);
