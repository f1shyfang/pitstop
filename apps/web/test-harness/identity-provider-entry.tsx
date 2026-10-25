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
      <style>{`body{margin:0;background:#f5f3ef;color:#24221f;font:15px/1.5 system-ui,sans-serif}.harness{max-width:920px;margin:32px auto;padding:24px}.surface{background:white;border:1px solid #e5e1db;border-radius:16px;padding:24px;margin:16px 0}.label{font-size:12px;letter-spacing:.12em;text-transform:uppercase;color:#76716a}.info-row{display:flex;flex-wrap:wrap;align-items:center;justify-content:space-between;gap:16px;padding:14px 0;border-bottom:1px solid #eee}.row-control{display:flex;flex-wrap:wrap;align-items:center;gap:8px;max-width:100%}.button,button{border:1px solid #d5d0c8;border-radius:8px;background:white;padding:9px 14px;color:inherit;cursor:pointer}.dark{background:#282522;color:white}.section-space{margin-top:20px}label{display:grid;gap:6px;margin:10px 0}input{padding:10px;border:1px solid #d5d0c8;border-radius:8px}`}</style>
      <div className="harness">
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
