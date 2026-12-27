"use client";

import { createContext, type ReactNode, useContext, useState } from "react";
import {
  useWorkspace,
  type WorkspaceState,
} from "@/components/providers/workspace-provider";
import type {
  IndustryProfile,
  suggestProfile,
} from "../domain/industry-profile";

export type Industry = Parameters<typeof suggestProfile>[0];
type Selection = { industry: Industry; profile: IndustryProfile };
type Session = {
  key: string;
  workspaceId: string;
  selection: Selection | null;
  apply: (selection: Selection | null) => void;
};

const ProfileContext = createContext<Session | null>(null);

function scopeKey(identity: WorkspaceState) {
  const selected = identity.selectedWorkspace;
  return identity.status === "ready" &&
    identity.actor &&
    selected &&
    !identity.signOutPending &&
    !identity.signOutFailure
    ? JSON.stringify([
        identity.actor.id,
        selected.id,
        selected.role,
        selected.joinedAt,
        identity.generation,
      ])
    : null;
}

// A single in-memory selection survives navigation between Brand and Studio.
// Never retain private phrases across an identity or workspace transition.
export function IndustryProfileScope({ children }: { children: ReactNode }) {
  const identity = useWorkspace();
  const key = scopeKey(identity);
  const [slot, setSlot] = useState<{
    key: string;
    selection: Selection;
  } | null>(null);
  if (slot && slot.key !== key) setSlot(null);
  const session: Session | null =
    key && identity.selectedWorkspace
      ? {
          key,
          workspaceId: identity.selectedWorkspace.id,
          selection: slot?.key === key ? slot.selection : null,
          apply: (selection) => {
            if (scopeKey(identity.current()) === key)
              setSlot(selection ? { key, selection } : null);
          },
        }
      : null;
  return (
    <ProfileContext.Provider value={session}>
      {children}
    </ProfileContext.Provider>
  );
}

export function useIndustryProfile(workspaceId: string) {
  const session = useContext(ProfileContext);
  return session?.workspaceId === workspaceId ? session : null;
}
