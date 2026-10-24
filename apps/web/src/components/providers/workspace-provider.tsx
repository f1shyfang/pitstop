"use client";
import { useAuth } from "@clerk/nextjs";
import {
  createContext,
  useCallback,
  useContext,
  useEffect,
  useRef,
  useState,
} from "react";
import type {
  ActorDto,
  BootstrapDto,
  WorkspaceSummary,
} from "@/lib/api/contracts";
import { apiFetch } from "@/lib/client/api-fetch";
import { WorkspaceFence } from "./workspace-fence";
export type WorkspaceState = {
  status: "loading" | "ready" | "signed_out" | "error";
  actor: ActorDto | null;
  workspaces: WorkspaceSummary[];
  selectedWorkspace: WorkspaceSummary | null;
  preferenceVersion: number;
  generation: number;
  selectWorkspace(id: string): Promise<void>;
  refresh(): Promise<void>;
  clear(): void;
  current(): WorkspaceState;
};
const Context = createContext<WorkspaceState | null>(null);
type WorkspaceSnapshot = Omit<
  WorkspaceState,
  "selectWorkspace" | "refresh" | "clear" | "current"
>;
export function WorkspaceProvider({ children }: { children: React.ReactNode }) {
  const { isLoaded, isSignedIn, userId: clerkUserId } = useAuth();
  const [state, setState] = useState<
    Omit<WorkspaceState, "selectWorkspace" | "refresh" | "clear" | "current">
  >({
    status: "loading",
    actor: null,
    workspaces: [],
    selectedWorkspace: null,
    preferenceVersion: 1,
    generation: 0,
  });
  const stateRef = useRef(state);
  stateRef.current = state;
  const clerkSubject = clerkUserId ?? null;
  const fence = useRef(new WorkspaceFence(clerkSubject));
  fence.current.setSubject(clerkSubject);
  const clear = useCallback(() => {
    fence.current.invalidate();
    const next: WorkspaceSnapshot = {
      status: "signed_out",
      actor: null,
      workspaces: [],
      selectedWorkspace: null,
      preferenceVersion: 1,
      generation: stateRef.current.generation + 1,
    };
    stateRef.current = next;
    setState(next);
  }, []);
  const refresh = useCallback(async () => {
    const token = fence.current.begin(clerkSubject);
    if (!isLoaded || !isSignedIn || !clerkSubject) {
      clear();
      return;
    }
    const loading: WorkspaceSnapshot = {
      ...stateRef.current,
      status: "loading",
      generation: stateRef.current.generation + 1,
    };
    stateRef.current = loading;
    setState(loading);
    const stillCurrent = () => fence.current.isCurrent(token) && isSignedIn;
    try {
      const data = await apiFetch<BootstrapDto>("/api/identity/bootstrap", {
        method: "POST",
        body: "{}",
      });
      const rows = [...data.workspaces];
      let cursor = data.nextWorkspaceCursor;
      while (cursor) {
        const page = await apiFetch<{
          items: WorkspaceSummary[];
          nextCursor: string | null;
        }>(`/api/identity/workspaces?cursor=${encodeURIComponent(cursor)}`);
        for (const row of page.items)
          if (!rows.some((item) => item.id === row.id)) rows.push(row);
        cursor = page.nextCursor;
        if (!stillCurrent()) return;
      }
      if (!stillCurrent()) return;
      const selected =
        rows.find((item) => item.id === data.selectedWorkspaceId) ?? null;
      const ready: WorkspaceSnapshot = {
        status: "ready",
        actor: data.actor,
        workspaces: rows,
        selectedWorkspace: selected,
        preferenceVersion: data.preferenceVersion,
        generation: stateRef.current.generation + 1,
      };
      stateRef.current = ready;
      setState(ready);
    } catch {
      if (!stillCurrent()) return;
      const failed: WorkspaceSnapshot = {
        ...stateRef.current,
        status: "error",
        actor: null,
        workspaces: [],
        selectedWorkspace: null,
        generation: stateRef.current.generation + 1,
      };
      stateRef.current = failed;
      setState(failed);
    }
  }, [clear, clerkSubject, isLoaded, isSignedIn]);
  useEffect(() => {
    void refresh();
  }, [refresh]);
  const selectWorkspace = useCallback(
    async (id: string) => {
      const before = stateRef.current;
      const row = before.workspaces.find((item) => item.id === id);
      if (!row) throw new Error("Workspace is not available to this account.");
      if (before.selectedWorkspace?.id === id) return;
      const actorId = before.actor?.id;
      const token = fence.current.begin();
      const expectedGeneration = before.generation + 1;
      const switching: WorkspaceSnapshot = {
        ...before,
        selectedWorkspace: row,
        generation: expectedGeneration,
      };
      stateRef.current = switching;
      setState(switching);
      const stillCurrent = () =>
        fence.current.isCurrent(token) &&
        stateRef.current.actor?.id === actorId &&
        stateRef.current.selectedWorkspace?.id === id &&
        stateRef.current.generation === expectedGeneration;
      try {
        const result = await apiFetch<{ preferences: { version: number } }>(
          "/api/identity/me/preferences",
          {
            method: "PATCH",
            body: JSON.stringify({
              selectedWorkspaceId: id,
              version: before.preferenceVersion,
            }),
          },
        );
        if (!stillCurrent())
          throw new DOMException("Workspace context changed.", "AbortError");
        const selected: WorkspaceSnapshot = {
          ...stateRef.current,
          preferenceVersion: result.preferences.version,
          generation: stateRef.current.generation + 1,
        };
        stateRef.current = selected;
        setState(selected);
      } catch (error) {
        if (!stillCurrent())
          throw new DOMException("Workspace context changed.", "AbortError");
        void refresh();
        throw error;
      }
    },
    [refresh],
  );
  const current = () => ({
    ...stateRef.current,
    selectWorkspace,
    refresh,
    clear,
    current,
  });
  const value: WorkspaceState = {
    ...state,
    selectWorkspace,
    refresh,
    clear,
    current,
  };
  return <Context.Provider value={value}>{children}</Context.Provider>;
}
export function useWorkspace(): WorkspaceState {
  const value = useContext(Context);
  if (!value)
    throw new Error("useWorkspace must be used inside WorkspaceProvider.");
  return value;
}
