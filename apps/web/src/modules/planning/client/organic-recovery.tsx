"use client";

import {
  createContext,
  type ReactNode,
  useContext,
  useEffect,
  useRef,
  useState,
} from "react";
import type { WorkspaceState } from "@/components/providers/workspace-provider";

type Edits = {
  campaignId: string;
  format?: string;
  pace?: string;
  captions?: boolean;
};
type Memory = { current: Edits | null };
const Context = createContext<Memory | null>(null);

// The routed planner unmounts while Identity refreshes. Retain only changed
// choices, in memory, until the same membership and draft are confirmed.
export function OrganicRecoveryScope({
  identity,
  subject,
  children,
}: {
  identity: WorkspaceState;
  subject: string;
  children: ReactNode;
}) {
  const workspace = identity.selectedWorkspace;
  const membership =
    identity.status === "ready" && identity.actor && workspace
      ? JSON.stringify([
          identity.actor.id,
          workspace.id,
          workspace.role,
          workspace.joinedAt,
        ])
      : null;
  const refreshing =
    (identity.status === "loading" && !workspace) ||
    (identity.status === "error" && identity.bootstrapFailure === "transient");
  const [slot, setSlot] = useState<{
    subject: string;
    membership: string;
    memory: Memory;
  } | null>(null);
  if (
    membership &&
    (slot?.subject !== subject || slot.membership !== membership)
  ) {
    setSlot({ subject, membership, memory: { current: null } });
  } else if (!membership && slot && (!refreshing || slot.subject !== subject)) {
    setSlot(null);
  }
  useEffect(() => {
    if (!slot) return;
    const warn = (event: BeforeUnloadEvent) => {
      if (!slot.memory.current) return;
      event.preventDefault();
      event.returnValue = true;
    };
    window.addEventListener("beforeunload", warn);
    return () => window.removeEventListener("beforeunload", warn);
  }, [slot]);
  return (
    <Context.Provider
      value={
        membership &&
        slot?.membership === membership &&
        slot.subject === subject
          ? slot.memory
          : null
      }
    >
      {children}
    </Context.Provider>
  );
}

export function useOrganicRecovery() {
  const shared = useContext(Context);
  const local = useRef<Edits | null>(null);
  return shared ?? local;
}
