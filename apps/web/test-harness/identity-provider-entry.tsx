import { useLayoutEffect, useState } from "react";
import { createRoot } from "react-dom/client";
import Slowlane from "@/components/fastlane/app";
import {
  useWorkspace,
  WorkspaceProvider,
} from "@/components/providers/workspace-provider";
import { useWorkspaceApi } from "@/lib/client/api-fetch";
import {
  IdentityAccount,
  IdentityActivity,
  IdentityLanguage,
  IdentityMembers,
  IdentityNotifications,
  IdentityProfilePreferences,
  IdentityWorkspaces,
  InvitationAcceptance,
} from "@/modules/identity/client/settings";

type HarnessWindow = Window & {
  __identitySnapshot?: () => Record<string, unknown>;
  __identitySelect?: (workspaceId: string) => Promise<void>;
  __identityRefresh?: () => Promise<void>;
  __identityStartRequest?: (kind: string) => void;
  __identityResult?: { kind: string; status: string; error?: string } | null;
  __identityOpenShell?: () => void;
  __identityOpenInvitation?: () => void;
  __identityWorkspaces?: () => string[];
  __identityNavigate?: (path: string) => void;
};
function Probe() {
  const state = useWorkspace();
  const { request } = useWorkspaceApi();
  const [view, setView] = useState<"settings" | "shell" | "invitation">(
    "settings",
  );
  const w = window as HarnessWindow;
  const current = state.current();
  useLayoutEffect(() => {
    w.__identitySnapshot = () => {
      const snapshot = state.current();
      return {
        status: snapshot.status,
        actorId: snapshot.actor?.id ?? null,
        workspaceId: snapshot.selectedWorkspace?.id ?? null,
        role: snapshot.selectedWorkspace?.role ?? null,
        preferenceVersion: snapshot.preferenceVersion,
        generation: snapshot.generation,
      };
    };
    w.__identityWorkspaces = () =>
      state.current().workspaces.map((workspace) => workspace.id);
    w.__identitySelect = (workspaceId) => state.selectWorkspace(workspaceId);
    w.__identityRefresh = () => state.refresh();
    w.__identityOpenShell = () => {
      w.__identityNavigate?.("/home");
      setView("shell");
    };
    w.__identityOpenInvitation = () => setView("invitation");
    w.__identityStartRequest = (kind) => {
      void request<unknown>(
        `/api/test/:workspaceId?kind=${encodeURIComponent(kind)}`,
      )
        .then(() => {
          w.__identityResult = { kind, status: "resolved" };
        })
        .catch((error: unknown) => {
          w.__identityResult = {
            kind,
            status: "rejected",
            error: error instanceof Error ? error.name : "unknown",
          };
        });
    };
  }, [request, state]);
  if (view === "shell") return <Slowlane />;
  if (view === "invitation") return <InvitationAcceptance />;
  return (
    <main>
      <div className="settings-page">
        <h1>Identity provider browser harness</h1>
        <output id="workspace-state">
          {JSON.stringify({
            status: current.status,
            actorId: current.actor?.id ?? null,
            workspaceId: current.selectedWorkspace?.id ?? null,
            role: current.selectedWorkspace?.role ?? null,
            generation: current.generation,
          })}
        </output>
        <p>
          Only deterministic test data. No Clerk session or provider
          credentials.
        </p>
        <IdentityWorkspaces
          notify={(message) => {
            (
              window as Window & { __identityNotice?: string }
            ).__identityNotice = message;
          }}
        />
        <IdentityMembers
          notify={(message) => {
            (
              window as Window & { __identityNotice?: string }
            ).__identityNotice = message;
          }}
        />
        <IdentityActivity />
        <IdentityLanguage />
        <IdentityNotifications />
        <IdentityProfilePreferences />
        <IdentityAccount />
      </div>
    </main>
  );
}
const mount = document.getElementById("root");
if (!mount) throw new Error("Identity harness root element is missing.");
createRoot(mount).render(
  <WorkspaceProvider>
    <Probe />
  </WorkspaceProvider>,
);
