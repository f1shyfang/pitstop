"use client";

import {
  createContext,
  type ReactNode,
  useContext,
  useRef,
  useState,
} from "react";
import type { WorkspaceState } from "@/components/providers/workspace-provider";

export type WorkspaceDetail = {
  name: string;
  version: number;
  role: "owner" | "member";
};

type Recovery = {
  detail?: WorkspaceDetail;
  draft?: string;
  unresolved?: number;
  conflict?: number;
};

const RecoveryContext = createContext<{ current: Recovery } | null>(null);

// The routed Settings tree is unmounted during bootstrap. Keep at most one
// editor in memory, never in browser storage or across membership changes.
export function WorkspaceRenameScope({
  identity,
  subject,
  children,
}: {
  identity: WorkspaceState;
  subject: string;
  children: ReactNode;
}) {
  const workspace = identity.selectedWorkspace;
  const [slot, setSlot] = useState<{
    subject: string;
    owner: string;
    memory: { current: Recovery };
  } | null>(null);
  const owner =
    identity.status === "ready" && identity.actor && workspace?.role === "owner"
      ? JSON.stringify([identity.actor.id, workspace.id, workspace.joinedAt])
      : null;
  const refreshing =
    (identity.status === "loading" && !workspace) ||
    (identity.status === "error" && identity.bootstrapFailure === "transient");

  if (owner && (slot?.subject !== subject || slot.owner !== owner)) {
    setSlot({ subject, owner, memory: { current: {} } });
  } else if (!owner && slot && (!refreshing || slot.subject !== subject)) {
    setSlot(null);
  }
  return (
    <RecoveryContext.Provider
      value={
        owner && slot?.owner === owner && slot.subject === subject
          ? slot.memory
          : null
      }
    >
      {children}
    </RecoveryContext.Provider>
  );
}

export function useRenameRecovery() {
  const shared = useContext(RecoveryContext);
  const local = useRef<Recovery>({});
  return shared ?? local;
}
