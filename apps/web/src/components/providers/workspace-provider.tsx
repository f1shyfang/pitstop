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
  const clear = useCallback(
    () =>
      setState((s) => ({
        status: "signed_out",
        actor: null,
        workspaces: [],
        selectedWorkspace: null,
        preferenceVersion: 1,
        generation: s.generation + 1,
      })),
    [],
  );
  const refresh = useCallback(async () => {
    if (!isLoaded || !isSignedIn || !clerkUserId) {
      clear();
      return;
    }
    setState((s) => ({
      ...s,
      status: "loading",
      generation: s.generation + 1,
    }));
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
      }
      const selected =
        rows.find((item) => item.id === data.selectedWorkspaceId) ?? null;
      setState((s) => ({
        status: "ready",
        actor: data.actor,
        workspaces: rows,
        selectedWorkspace: selected,
        preferenceVersion: data.preferenceVersion,
        generation: s.generation + 1,
      }));
    } catch {
      setState((s) => ({
        ...s,
        status: "error",
        actor: null,
        workspaces: [],
        selectedWorkspace: null,
        generation: s.generation + 1,
      }));
    }
  }, [clear, clerkUserId, isLoaded, isSignedIn]);
  useEffect(() => {
    void refresh();
  }, [refresh]);
  const selectWorkspace = useCallback(async (id: string) => {
    const row = stateRef.current.workspaces.find((item) => item.id === id);
    if (!row) throw new Error("Workspace is not available to this account.");
    const result = await apiFetch<{ preferences: { version: number } }>(
      "/api/identity/me/preferences",
      {
        method: "PATCH",
        body: JSON.stringify({
          selectedWorkspaceId: id,
          version: stateRef.current.preferenceVersion,
        }),
      },
    );
    setState((s) => ({
      ...s,
      selectedWorkspace: row,
      preferenceVersion: result.preferences.version,
      generation: s.generation + 1,
    }));
  }, []);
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
