"use client";

import { useAuth } from "@clerk/nextjs";
import { usePathname } from "next/navigation";
import {
  createContext,
  type ReactNode,
  type RefObject,
  useContext,
  useLayoutEffect,
  useRef,
} from "react";
import { useWorkspace } from "@/components/providers/workspace-provider";

export type Goal = { text: string; version: number | null };
export type GoalCommand = {
  body: string;
  key: string;
  at: number;
  acknowledged: boolean;
  receiptVersion?: number;
};

type Draft = {
  membership: string;
  base: Goal;
  draft: string;
  command: GoalCommand | null;
  knownVersion: number;
};
const DraftContext = createContext<{
  membership: string;
  record: RefObject<Draft | null>;
} | null>(null);

export function useGoalDraft() {
  return useContext(DraftContext);
}

// Keep a single private edit above the workspace generation remount. Closing
// the page or leaving Strategy destroys the holder, including any pending key.
export function GoalDraftScope({ children }: { children: ReactNode }) {
  const path = usePathname();
  if (path !== "/strategy") return children;
  return <StrategySession>{children}</StrategySession>;
}
function StrategySession({ children }: { children: ReactNode }) {
  const auth = useAuth();
  const workspace = useWorkspace();
  const session =
    auth.isLoaded &&
    auth.isSignedIn &&
    auth.userId &&
    auth.sessionId &&
    !workspace.signOutPending &&
    !workspace.signOutFailure
      ? JSON.stringify([auth.userId, auth.sessionId])
      : null;
  const selected = workspace.selectedWorkspace;
  const membership =
    session && workspace.status === "ready" && workspace.actor && selected
      ? JSON.stringify([
          session,
          workspace.actor.id,
          selected.id,
          selected.role,
          selected.joinedAt,
        ])
      : null;
  const record = useRef<Draft | null>(null);
  const previousSession = useRef(session);
  useLayoutEffect(() => {
    const preserving =
      session &&
      previousSession.current === session &&
      workspace.status === "loading";
    if (!preserving && record.current?.membership !== membership)
      record.current = null;
    previousSession.current = session;
  }, [membership, session, workspace.status]);
  return (
    <DraftContext.Provider value={membership ? { membership, record } : null}>
      {children}
    </DraftContext.Provider>
  );
}
