"use client";

import { useAuth, useClerk } from "@clerk/nextjs";
import {
  createContext,
  useCallback,
  useContext,
  useEffect,
  useMemo,
  useRef,
  useState,
} from "react";
import type {
  ActorDto,
  BootstrapDto,
  WorkspaceSummary,
} from "@/lib/api/contracts";
import { ApiError, apiFetch, NetworkError } from "@/lib/client/api-fetch";
import { WorkspaceRenameScope } from "@/modules/identity/client/workspace-rename-recovery";
import { OrganicRecoveryScope } from "@/modules/planning/client/organic-recovery";
import { WorkspaceFence } from "./workspace-fence";

export type WorkspaceState = {
  status: "loading" | "ready" | "signed_out" | "error";
  bootstrapFailure?: "transient" | "unavailable";
  actor: ActorDto | null;
  workspaces: WorkspaceSummary[];
  selectedWorkspace: WorkspaceSummary | null;
  preferenceVersion: number;
  generation: number;
  selectWorkspace(id: string): Promise<void>;
  refresh(reason?: "resource-denied"): Promise<void>;
  clear(): void;
  signOut(): Promise<void>;
  signOutFailure: boolean;
  signOutPending: boolean;
  updatePreferenceVersion(version: number): void;
  current(): WorkspaceState;
};

type InternalSnapshot = Omit<
  WorkspaceState,
  | "selectWorkspace"
  | "refresh"
  | "clear"
  | "signOut"
  | "signOutFailure"
  | "signOutPending"
  | "updatePreferenceVersion"
  | "current"
> & { authEpoch: number };

type AuthBinding = {
  tuple: string;
  epoch: number;
  subject: string;
  ready: boolean;
  unavailableStatus: "loading" | "signed_out";
};

const Context = createContext<WorkspaceState | null>(null);
const abortError = () =>
  new DOMException("Workspace context changed.", "AbortError");

function publicState(
  snapshot: InternalSnapshot,
): Omit<
  WorkspaceState,
  | "selectWorkspace"
  | "refresh"
  | "clear"
  | "signOut"
  | "signOutFailure"
  | "signOutPending"
  | "updatePreferenceVersion"
  | "current"
> {
  return {
    status: snapshot.status,
    bootstrapFailure: snapshot.bootstrapFailure,
    actor: snapshot.actor,
    workspaces: snapshot.workspaces,
    selectedWorkspace: snapshot.selectedWorkspace,
    preferenceVersion: snapshot.preferenceVersion,
    generation: snapshot.generation,
  };
}

export function WorkspaceProvider({ children }: { children: React.ReactNode }) {
  const {
    isLoaded,
    isSignedIn,
    userId: clerkUserId,
    sessionId: clerkSessionId,
  } = useAuth();
  const clerk = useClerk();
  const authTuple = JSON.stringify([
    isLoaded === true,
    isSignedIn === true,
    clerkUserId ?? null,
    clerkSessionId ?? null,
  ]);
  const sessionTuple = JSON.stringify([
    clerkUserId ?? null,
    clerkSessionId ?? null,
  ]);

  const generation = useRef(0);
  const allocateGeneration = useCallback(() => {
    generation.current += 1;
    return generation.current;
  }, []);

  const authBindingRef = useRef<AuthBinding | null>(null);
  if (!authBindingRef.current) {
    authBindingRef.current = {
      tuple: authTuple,
      epoch: 0,
      subject: JSON.stringify([0, authTuple]),
      ready:
        isLoaded === true &&
        isSignedIn === true &&
        Boolean(clerkUserId) &&
        Boolean(clerkSessionId),
      unavailableStatus:
        isLoaded === true && isSignedIn === false ? "signed_out" : "loading",
    };
  } else if (authBindingRef.current.tuple !== authTuple) {
    const epoch = authBindingRef.current.epoch + 1;
    allocateGeneration();
    authBindingRef.current = {
      tuple: authTuple,
      epoch,
      subject: JSON.stringify([epoch, authTuple]),
      ready:
        isLoaded === true &&
        isSignedIn === true &&
        Boolean(clerkUserId) &&
        Boolean(clerkSessionId),
      unavailableStatus:
        isLoaded === true && isSignedIn === false ? "signed_out" : "loading",
    };
  } else {
    authBindingRef.current = {
      ...authBindingRef.current,
      ready:
        isLoaded === true &&
        isSignedIn === true &&
        Boolean(clerkUserId) &&
        Boolean(clerkSessionId),
      unavailableStatus:
        isLoaded === true && isSignedIn === false ? "signed_out" : "loading",
    };
  }
  const authBinding = authBindingRef.current;

  const [state, setState] = useState<InternalSnapshot>(() => ({
    status: "loading",
    actor: null,
    workspaces: [],
    selectedWorkspace: null,
    preferenceVersion: 1,
    generation: generation.current,
    authEpoch: authBinding.epoch,
  }));
  const stateRef = useRef(state);
  stateRef.current = state;
  const fence = useRef(new WorkspaceFence(authBinding.subject));
  fence.current.setSubject(authBinding.subject);

  const operationSequence = useRef(0);
  const activeOperation = useRef<{
    subject: string;
    controller: AbortController;
    needsAccessCheck?: boolean;
  } | null>(null);
  const mounted = useRef(true);
  const isMounted = useCallback(() => mounted.current, []);
  const [signOutFailure, setSignOutFailure] = useState(false);
  const [signOutPending, setSignOutPending] = useState(false);
  const signOutAttempt = useRef(0);
  const signOutInFlight = useRef(false);
  const signOutLockedSession = useRef<string | null>(null);

  const write = useCallback((next: InternalSnapshot) => {
    stateRef.current = next;
    setState(next);
  }, []);

  const bindingIsCurrent = useCallback(
    (epoch: number, subject: string, requireReady = true) => {
      const live = authBindingRef.current;
      return (
        isMounted() &&
        live?.epoch === epoch &&
        live.subject === subject &&
        (!requireReady || live.ready) &&
        fence.current.isSubject(subject)
      );
    },
    [isMounted],
  );

  const clear = useCallback(() => {
    if (!bindingIsCurrent(authBinding.epoch, authBinding.subject, false))
      return;
    if (activeOperation.current?.subject === authBinding.subject) {
      activeOperation.current.controller.abort();
      activeOperation.current = null;
    }
    fence.current.invalidate();
    operationSequence.current += 1;
    const next: InternalSnapshot = {
      status: "signed_out",
      actor: null,
      workspaces: [],
      selectedWorkspace: null,
      preferenceVersion: 1,
      generation: allocateGeneration(),
      authEpoch: authBinding.epoch,
    };
    write(next);
  }, [
    allocateGeneration,
    authBinding.epoch,
    authBinding.subject,
    bindingIsCurrent,
    write,
  ]);

  const signOut = useCallback(async () => {
    // Retry only with a live Clerk session, even when workspace content is cleared.
    if (!bindingIsCurrent(authBinding.epoch, authBinding.subject)) return;
    if (signOutInFlight.current) return;
    signOutInFlight.current = true;
    const attempt = ++signOutAttempt.current;
    const session = sessionTuple;
    signOutLockedSession.current = session;
    setSignOutFailure(false);
    setSignOutPending(true);
    clear();
    try {
      await clerk.signOut();
    } catch {
      if (
        signOutAttempt.current === attempt &&
        signOutLockedSession.current === session &&
        isMounted()
      )
        setSignOutFailure(true);
    } finally {
      if (signOutAttempt.current === attempt) {
        signOutInFlight.current = false;
        setSignOutPending(false);
      }
    }
  }, [
    authBinding.epoch,
    authBinding.subject,
    bindingIsCurrent,
    clear,
    clerk,
    isMounted,
    sessionTuple,
  ]);

  useEffect(() => {
    if (!signOutLockedSession.current) return;
    const signedOut =
      !authBinding.ready && authBinding.unavailableStatus === "signed_out";
    const replacement =
      authBinding.ready && signOutLockedSession.current !== sessionTuple;
    if (!signedOut && !replacement) return;
    // Pause through transient loading. Only a new active session can unlock
    // workspace bootstrap for a different subject.
    if (replacement) signOutLockedSession.current = null;
    signOutAttempt.current += 1;
    signOutInFlight.current = false;
    setSignOutFailure(false);
    setSignOutPending(false);
  }, [authBinding.ready, authBinding.unavailableStatus, sessionTuple]);

  const locked =
    authBinding.ready && signOutLockedSession.current === sessionTuple;
  const maskedStatus = locked
    ? "signed_out"
    : authBinding.ready
      ? "loading"
      : authBinding.unavailableStatus;

  const updatePreferenceVersion = useCallback(
    (version: number) => {
      if (!bindingIsCurrent(authBinding.epoch, authBinding.subject, true))
        return;
      if (!Number.isSafeInteger(version) || version < 1) return;
      const current = stateRef.current;
      if (
        current.authEpoch !== authBinding.epoch ||
        current.status !== "ready" ||
        !current.actor
      )
        return;
      write({ ...current, preferenceVersion: version });
    },
    [authBinding.epoch, authBinding.subject, bindingIsCurrent, write],
  );

  const refresh = useCallback(
    async function refreshWorkspace(reason?: "resource-denied"): Promise<void> {
      if (!bindingIsCurrent(authBinding.epoch, authBinding.subject, false))
        return;
      if (signOutLockedSession.current === sessionTuple) return;
      const live = authBindingRef.current;
      if (!live?.ready) return;
      const previous = stateRef.current;
      // A restricted chat resource may return 404 to a current member. Check
      // membership without remounting that same resource and asking again.
      const recheck =
        reason === "resource-denied" &&
        previous.status === "ready" &&
        previous.authEpoch === authBinding.epoch &&
        previous.actor &&
        previous.selectedWorkspace;
      if (recheck && activeOperation.current) {
        // A denial may refer to a newer membership than the in-flight read.
        activeOperation.current.needsAccessCheck = true;
        return;
      }
      let sameMembership = false;

      if (activeOperation.current) activeOperation.current.controller.abort();
      const controller = new AbortController();
      activeOperation.current = { subject: authBinding.subject, controller };
      const token = fence.current.begin(authBinding.subject);
      const operation = ++operationSequence.current;
      if (!recheck)
        write({
          status: "loading",
          actor: null,
          workspaces: [],
          selectedWorkspace: null,
          preferenceVersion:
            previous.authEpoch === authBinding.epoch
              ? previous.preferenceVersion
              : 1,
          generation: allocateGeneration(),
          authEpoch: authBinding.epoch,
        });

      const stillCurrent = () =>
        bindingIsCurrent(authBinding.epoch, authBinding.subject, true) &&
        fence.current.isCurrent(token) &&
        operationSequence.current === operation &&
        activeOperation.current?.controller === controller &&
        !controller.signal.aborted;

      try {
        const data = await apiFetch<BootstrapDto>("/api/identity/bootstrap", {
          method: "POST",
          body: "{}",
          signal: controller.signal,
        });
        if (!stillCurrent()) return;

        const rows = [...data.workspaces];
        let cursor = data.nextWorkspaceCursor;
        while (cursor) {
          if (!stillCurrent()) return;
          const page = await apiFetch<{
            items: WorkspaceSummary[];
            nextCursor: string | null;
          }>(`/api/identity/workspaces?cursor=${encodeURIComponent(cursor)}`, {
            signal: controller.signal,
          });
          if (!stillCurrent()) return;
          for (const row of page.items)
            if (!rows.some((item) => item.id === row.id)) rows.push(row);
          cursor = page.nextCursor;
        }
        if (!stillCurrent()) return;

        const selected =
          rows.find((item) => item.id === data.selectedWorkspaceId) ?? null;
        if (
          recheck &&
          selected &&
          data.actor.id === previous.actor?.id &&
          selected.id === recheck.id &&
          selected.role === recheck.role &&
          selected.joinedAt === recheck.joinedAt
        ) {
          sameMembership = true;
          return;
        }
        const ready: InternalSnapshot = {
          status: "ready",
          actor: data.actor,
          workspaces: rows,
          selectedWorkspace: selected,
          preferenceVersion: data.preferenceVersion,
          generation: allocateGeneration(),
          authEpoch: authBinding.epoch,
        };
        write(ready);
      } catch (cause) {
        if (!stillCurrent()) return;
        const transient =
          cause instanceof NetworkError ||
          (cause instanceof ApiError &&
            (cause.status === 408 ||
              cause.status === 429 ||
              cause.status >= 500));
        write({
          status: "error",
          bootstrapFailure: transient ? "transient" : "unavailable",
          actor: null,
          workspaces: [],
          selectedWorkspace: null,
          preferenceVersion: 1,
          generation: allocateGeneration(),
          authEpoch: authBinding.epoch,
        });
      } finally {
        if (activeOperation.current?.controller === controller) {
          const repeat =
            sameMembership &&
            activeOperation.current.needsAccessCheck &&
            stillCurrent();
          activeOperation.current = null;
          if (repeat) void refreshWorkspace("resource-denied");
        }
      }
    },
    [
      allocateGeneration,
      authBinding.epoch,
      authBinding.subject,
      bindingIsCurrent,
      sessionTuple,
      write,
    ],
  );

  const selectWorkspace = useCallback(
    async (id: string) => {
      if (!bindingIsCurrent(authBinding.epoch, authBinding.subject, false))
        throw abortError();
      if (!authBindingRef.current?.ready)
        throw new Error("Workspace context is not ready.");

      const before = stateRef.current;
      if (before.authEpoch !== authBinding.epoch || before.status !== "ready")
        throw new Error("Workspace context is not ready.");
      const row = before.workspaces.find((item) => item.id === id);
      if (!row) throw new Error("Workspace is not available to this account.");
      if (before.selectedWorkspace?.id === id) return;

      if (!bindingIsCurrent(authBinding.epoch, authBinding.subject, true))
        throw abortError();
      const actorId = before.actor?.id;
      if (activeOperation.current) activeOperation.current.controller.abort();
      const controller = new AbortController();
      activeOperation.current = { subject: authBinding.subject, controller };
      const token = fence.current.begin(authBinding.subject);
      const operation = ++operationSequence.current;
      const expectedGeneration = allocateGeneration();
      const switching: InternalSnapshot = {
        ...before,
        status: "loading",
        selectedWorkspace: row,
        generation: expectedGeneration,
      };
      write(switching);

      const stillCurrent = () =>
        bindingIsCurrent(authBinding.epoch, authBinding.subject, true) &&
        fence.current.isCurrent(token) &&
        operationSequence.current === operation &&
        activeOperation.current?.controller === controller &&
        !controller.signal.aborted &&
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
            signal: controller.signal,
          },
        );
        if (!stillCurrent()) throw abortError();
        write({
          ...stateRef.current,
          status: "ready",
          preferenceVersion: result.preferences.version,
          generation: allocateGeneration(),
        });
      } catch (error) {
        if (!stillCurrent()) throw abortError();
        void refresh();
        throw error;
      } finally {
        if (activeOperation.current?.controller === controller)
          activeOperation.current = null;
      }
    },
    [
      allocateGeneration,
      authBinding.epoch,
      authBinding.subject,
      bindingIsCurrent,
      refresh,
      write,
    ],
  );

  useEffect(() => {
    mounted.current = true;
    void refresh();
    return () => {
      mounted.current = false;
      if (activeOperation.current?.subject === authBinding.subject) {
        activeOperation.current.controller.abort();
        activeOperation.current = null;
      }
      if (fence.current.isSubject(authBinding.subject)) {
        operationSequence.current += 1;
        fence.current.invalidate();
      }
    };
  }, [authBinding.subject, refresh]);

  useEffect(() => {
    if (!authBinding.ready) return;
    const reconcile = () => void refresh();
    window.addEventListener("focus", reconcile);
    window.addEventListener("online", reconcile);
    return () => {
      window.removeEventListener("focus", reconcile);
      window.removeEventListener("online", reconcile);
    };
  }, [authBinding.ready, refresh]);

  const visibleSnapshot = useMemo<InternalSnapshot>(() => {
    const matchesBinding = state.authEpoch === authBinding.epoch;
    if (matchesBinding && authBinding.ready && !locked)
      return { ...state, generation: generation.current };
    return {
      status: maskedStatus,
      actor: null,
      workspaces: [],
      selectedWorkspace: null,
      preferenceVersion: 1,
      generation: generation.current,
      authEpoch: authBinding.epoch,
    };
  }, [authBinding, locked, maskedStatus, state]);

  const current = (): WorkspaceState => {
    const live = authBindingRef.current;
    const ownsBinding =
      live?.epoch === authBinding.epoch &&
      live.subject === authBinding.subject &&
      fence.current.isSubject(authBinding.subject) &&
      isMounted();
    const snapshot = stateRef.current;
    const mayExpose =
      ownsBinding &&
      live.ready &&
      signOutLockedSession.current !== sessionTuple &&
      snapshot.authEpoch === authBinding.epoch;
    const currentSnapshot: InternalSnapshot = mayExpose
      ? { ...snapshot, generation: generation.current }
      : {
          status: ownsBinding
            ? live.ready
              ? signOutLockedSession.current === sessionTuple
                ? "signed_out"
                : "loading"
              : live.unavailableStatus
            : "loading",
          actor: null,
          workspaces: [],
          selectedWorkspace: null,
          preferenceVersion: 1,
          generation: generation.current,
          authEpoch: live?.epoch ?? authBinding.epoch,
        };
    return {
      ...publicState(currentSnapshot),
      selectWorkspace,
      refresh,
      clear,
      signOut,
      signOutFailure: ownsBinding && locked && signOutFailure,
      signOutPending: ownsBinding && locked && signOutPending,
      updatePreferenceVersion,
      current,
    };
  };

  const value: WorkspaceState = {
    ...publicState(visibleSnapshot),
    selectWorkspace,
    refresh,
    clear,
    signOut,
    signOutFailure: locked && signOutFailure,
    signOutPending: locked && signOutPending,
    updatePreferenceVersion,
    current,
  };
  return (
    <Context.Provider value={value}>
      <WorkspaceRenameScope identity={value} subject={authBinding.subject}>
        <OrganicRecoveryScope identity={value} subject={authBinding.subject}>
          {children}
        </OrganicRecoveryScope>
      </WorkspaceRenameScope>
    </Context.Provider>
  );
}

export function useWorkspace(): WorkspaceState {
  const value = useContext(Context);
  if (!value)
    throw new Error("useWorkspace must be used inside WorkspaceProvider.");
  return value;
}
