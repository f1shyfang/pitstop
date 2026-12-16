"use client";
import { SignInButton, useAuth } from "@clerk/nextjs";
import {
  type ReactNode,
  useCallback,
  useEffect,
  useLayoutEffect,
  useMemo,
  useRef,
  useState,
} from "react";
import { Button, Empty, Modal, Toggle } from "@/components/fastlane/ui";
import { useWorkspace } from "@/components/providers/workspace-provider";
import { apiFetch, useWorkspaceApi } from "@/lib/client/api-fetch";
import { LANGUAGES } from "../domain/prefs";
import {
  PreferenceRecovery,
  useIdentityPreferenceState,
} from "./settings-preferences-state";
import {
  type WorkspaceCreateFrame,
  WorkspaceCreateRecovery,
  workspaceCreateWithTimeout,
  workspaceNameHash,
} from "./workspace-create-recovery";

function InfoRow({
  title,
  description,
  children,
}: {
  title: string;
  description?: string;
  children: ReactNode;
}) {
  return (
    <div className="info-row">
      <div>
        <strong>{title}</strong>
        {description && <p>{description}</p>}
      </div>
      <div className="row-control">{children}</div>
    </div>
  );
}

type Page<T> = { items: T[]; nextCursor: string | null };
type Member = {
  id: string;
  userId: string;
  displayName: string | null;
  email: string | null;
  role: "owner" | "member";
  joinedAt: string;
};
type Event = {
  id: string;
  action: string;
  targetType: string;
  targetId: string;
  actor: { id: string; displayName: string | null } | null;
  actorKind: string;
  metadata: Record<string, unknown>;
  createdAt: string;
};
type Invitation = {
  id: string;
  email: string;
  status: string;
  expiresAt: string;
  createdAt: string;
  deliveryStatus: string;
};
const path = (suffix: string) =>
  `/api/identity/workspaces/:workspaceId${suffix}`;
const messageOf = (error: unknown) =>
  error instanceof Error && error.name === "AbortError"
    ? ""
    : error instanceof Error
      ? error.message
      : "The request could not be completed.";

function useWorkspacePage<T extends { id: string }>(
  suffix: string,
  enabled = true,
) {
  const { request } = useWorkspaceApi();
  const { selectedWorkspace } = useWorkspace();
  const selectedWorkspaceId = selectedWorkspace?.id ?? null;
  const [items, setItems] = useState<T[]>([]);
  const [cursor, setCursor] = useState<string | null>(null);
  const [status, setStatus] = useState<"loading" | "ready" | "error">(
    "loading",
  );
  const [loadingMore, setLoadingMore] = useState(false);
  const [error, setError] = useState("");
  const [reload, setReload] = useState(0);
  const requestIdentity = useMemo(
    () => ({ enabled, reload, selectedWorkspaceId, suffix }),
    [enabled, reload, selectedWorkspaceId, suffix],
  );
  const requestIdentityRef = useRef(requestIdentity);
  requestIdentityRef.current = requestIdentity;
  useEffect(() => {
    const requestedIdentity = requestIdentity;
    if (!requestedIdentity.enabled) {
      setItems([]);
      setCursor(null);
      setStatus("ready");
      return;
    }
    if (!requestedIdentity.selectedWorkspaceId) {
      setItems([]);
      setCursor(null);
      setStatus("loading");
      return;
    }
    const controller = new AbortController();
    setStatus("loading");
    setError("");
    setItems([]);
    setCursor(null);
    request<Page<T>>(path(requestedIdentity.suffix), {
      signal: controller.signal,
    })
      .then((result) => {
        if (requestIdentityRef.current !== requestedIdentity) return;
        setItems(result.items);
        setCursor(result.nextCursor);
        setStatus("ready");
      })
      .catch((cause) => {
        if (
          !controller.signal.aborted &&
          requestIdentityRef.current === requestedIdentity &&
          (cause as Error)?.name !== "AbortError"
        ) {
          setError(messageOf(cause));
          setStatus("error");
        }
      });
    return () => controller.abort();
  }, [request, requestIdentity]);
  const loadMore = async () => {
    if (!cursor || loadingMore) return;
    const requestedIdentity = requestIdentity;
    setLoadingMore(true);
    setError("");
    try {
      const result = await request<Page<T>>(
        `${path(requestedIdentity.suffix)}?cursor=${encodeURIComponent(cursor)}`,
      );
      if (requestIdentityRef.current !== requestedIdentity) return;
      setItems((previous) => {
        const seen = new Set(previous.map((item) => item.id));
        return [
          ...previous,
          ...result.items.filter((item) => !seen.has(item.id)),
        ];
      });
      setCursor(result.nextCursor);
    } catch (cause) {
      if (
        requestIdentityRef.current === requestedIdentity &&
        (cause as Error)?.name !== "AbortError"
      )
        setError(messageOf(cause));
    } finally {
      setLoadingMore(false);
    }
  };
  return {
    items,
    setItems,
    cursor,
    status,
    loadingMore,
    error,
    refresh: () => setReload((n) => n + 1),
    loadMore,
    setError,
  };
}

export function IdentityAccount() {
  const identity = useWorkspace();
  const { actor, status } = identity;
  const [busy, setBusy] = useState(false);
  return (
    <section className="surface section-space">
      <h2 className="label">Signed-in account</h2>
      <p>Your signed-in account for this workspace.</p>
      {status === "loading" ? (
        <p role="status">Loading account…</p>
      ) : (
        <p>
          {actor?.displayName || "Name not set"}
          {actor?.email ? ` · ${actor.email}` : ""}
        </p>
      )}
      <Button
        disabled={busy}
        onClick={async () => {
          setBusy(true);
          try {
            await identity.signOut();
          } finally {
            setBusy(false);
          }
        }}
      >
        Sign out
      </Button>
    </section>
  );
}

export function IdentityWorkspaces({
  notify,
  initialCreating = false,
}: {
  notify: (message: string) => void;
  initialCreating?: boolean;
}) {
  const identity = useWorkspace();
  const selectedWorkspaceId = identity.selectedWorkspace?.id ?? null;
  const actorId = identity.actor?.id ?? null;
  const scopeKey = JSON.stringify([
    actorId,
    identity.generation,
    selectedWorkspaceId,
  ]);
  const { request } = useWorkspaceApi();
  const [editingScope, setEditingScope] = useState<string | null>(null);
  const [name, setName] = useState("");
  const [detail, setDetail] = useState<{
    scopeKey: string;
    name: string;
    version: number;
  } | null>(null);
  const currentDetail = detail?.scopeKey === scopeKey ? detail : null;
  const [detailReady, setDetailReady] = useState<string | null>(null);
  const detailsReady =
    identity.status === "ready" &&
    detailReady === scopeKey &&
    currentDetail !== null;
  const editing = detailsReady && editingScope === scopeKey;
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState("");
  const [creating, setCreating] = useState(initialCreating);
  const [newName, setNewName] = useState("");
  const [creatingBusy, setCreatingBusy] = useState(false);
  const createAuth = useAuth();
  const latestCreateAuth = useRef(createAuth);
  latestCreateAuth.current = createAuth;
  const createAlive = useRef(true);
  const preparingCreate = useRef<{
    actorId: string;
    sessionId: string;
    generation: number;
  } | null>(null);
  const confirmedAction = useRef<object | null>(null);
  const pendingCreateIntent = useRef<{
    actorId: string;
    sessionId: string;
    normalizedName: string;
    operationId: string;
    frame?: WorkspaceCreateFrame;
  } | null>(null);
  const storageActor =
    actorId ??
    (pendingCreateIntent.current?.sessionId === createAuth.sessionId
      ? pendingCreateIntent.current?.actorId
      : null);
  const creationRecovery = useMemo(
    () =>
      storageActor && createAuth.sessionId
        ? new WorkspaceCreateRecovery(storageActor, createAuth.sessionId)
        : null,
    [storageActor, createAuth.sessionId],
  );
  const [, redrawRecovery] = useState(0);
  const [reviewedCreation, setReviewedCreation] =
    useState<WorkspaceCreateFrame | null>(null);
  const [storageIssue, setStorageIssue] = useState("");
  const [withoutRecovery, setWithoutRecovery] = useState(false);
  const [checkedCreationStore, setCheckedCreationStore] =
    useState<WorkspaceCreateRecovery | null>(null);
  useEffect(() => {
    creationRecovery?.read();
    setCheckedCreationStore(creationRecovery);
    setReviewedCreation(null);
    setStorageIssue("");
    setWithoutRecovery(false);
    redrawRecovery((n) => n + 1);
  }, [creationRecovery]);
  const activeCreateAttempt = useRef<{
    actorId: string;
    intent: NonNullable<typeof pendingCreateIntent.current>;
    controller: AbortController;
  } | null>(null);
  const abandonCreateAttempt = useCallback(() => {
    preparingCreate.current = null;
    confirmedAction.current = null;
    activeCreateAttempt.current?.controller.abort();
    activeCreateAttempt.current = null;
    setCreatingBusy(false);
  }, []);
  useEffect(() => {
    createAlive.current = true;
    return () => {
      createAlive.current = false;
      confirmedAction.current = null;
      preparingCreate.current = null;
      activeCreateAttempt.current?.controller.abort();
      activeCreateAttempt.current = null;
    };
  }, []);
  useEffect(() => {
    const preparation = preparingCreate.current;
    if (
      preparation &&
      (identity.status !== "ready" ||
        preparation.actorId !== actorId ||
        preparation.sessionId !== createAuth.sessionId ||
        preparation.generation !== identity.generation)
    ) {
      preparingCreate.current = null;
      setCreatingBusy(false);
    }
    if (identity.status === "signed_out") {
      pendingCreateIntent.current = null;
      abandonCreateAttempt();
      return;
    }
    if (identity.status !== "ready" || !actorId) return;
    if (
      pendingCreateIntent.current?.actorId !== actorId ||
      pendingCreateIntent.current?.sessionId !== createAuth.sessionId
    )
      pendingCreateIntent.current = null;
    const active = activeCreateAttempt.current;
    if (
      active &&
      (active.actorId !== actorId ||
        active.intent.sessionId !== createAuth.sessionId)
    )
      abandonCreateAttempt();
  }, [
    abandonCreateAttempt,
    actorId,
    identity.status,
    identity.generation,
    createAuth.sessionId,
  ]);
  useEffect(() => {
    setDetail(null);
    setDetailReady(null);
    setEditingScope(null);
    setBusy(false);
    setError("");
    if (!selectedWorkspaceId || !actorId || identity.status !== "ready") return;
    const expectedScope = scopeKey;
    const getCurrentIdentity = identity.current;
    const isCurrentScope = () => {
      const current = getCurrentIdentity();
      return (
        current.status === "ready" &&
        current.actor?.id === actorId &&
        current.generation === identity.generation &&
        current.selectedWorkspace?.id === selectedWorkspaceId
      );
    };
    const controller = new AbortController();
    let live = true;
    request<{ workspace: { name: string }; version: number }>(path(""), {
      signal: controller.signal,
    })
      .then((result) => {
        if (!live || !isCurrentScope()) return;
        if (
          typeof result.workspace?.name !== "string" ||
          !Number.isSafeInteger(result.version) ||
          result.version < 1
        ) {
          setError("Workspace details could not be loaded.");
          return;
        }
        setDetail({
          scopeKey: expectedScope,
          name: result.workspace.name,
          version: result.version,
        });
        setDetailReady(expectedScope);
      })
      .catch((cause) => {
        if (live && isCurrentScope() && (cause as Error)?.name !== "AbortError")
          setError(messageOf(cause));
      });
    return () => {
      live = false;
      controller.abort();
    };
  }, [
    actorId,
    identity.current,
    identity.generation,
    identity.status,
    request,
    scopeKey,
    selectedWorkspaceId,
  ]);
  const save = async () => {
    const current = identity.current();
    if (
      !currentDetail ||
      !detailsReady ||
      editingScope !== scopeKey ||
      !selectedWorkspaceId ||
      !actorId ||
      identity.selectedWorkspace?.role !== "owner" ||
      current.status !== "ready" ||
      current.actor?.id !== actorId ||
      current.generation !== identity.generation ||
      current.selectedWorkspace?.id !== selectedWorkspaceId ||
      !name.trim()
    )
      return;
    setBusy(true);
    setError("");
    try {
      await request<{ version: number }>(path(""), {
        method: "PATCH",
        body: JSON.stringify({
          name: name.trim(),
          version: currentDetail.version,
        }),
      });
      const afterSave = identity.current();
      if (
        afterSave.status !== "ready" ||
        afterSave.actor?.id !== actorId ||
        afterSave.generation !== identity.generation ||
        afterSave.selectedWorkspace?.id !== selectedWorkspaceId
      )
        return;
      await identity.refresh();
      setEditingScope(null);
      notify("Workspace name saved.");
    } catch (cause) {
      const failedIn = identity.current();
      if (
        failedIn.actor?.id === actorId &&
        failedIn.generation === identity.generation &&
        failedIn.selectedWorkspace?.id === selectedWorkspaceId &&
        (cause as Error)?.name !== "AbortError"
      )
        setError(messageOf(cause));
    } finally {
      setBusy(false);
    }
  };
  const recoveryFrame = creationRecovery?.frame;
  const recoveredCreation =
    !!recoveryFrame?.marker && !pendingCreateIntent.current;
  const acknowledgedWorkspaceId = recoveredCreation
    ? recoveryFrame?.marker?.acknowledgedWorkspaceId
    : undefined;
  const confirmedMembership =
    acknowledgedWorkspaceId && identity.status === "ready"
      ? identity.workspaces.find(
          (workspace) => workspace.id === acknowledgedWorkspaceId,
        )
      : undefined;
  const recoveryProblem =
    !withoutRecovery && !!(recoveryFrame?.error || storageIssue);
  const recoverConfirmed = async (select: boolean) => {
    const before = identity.current();
    const sessionId = createAuth.sessionId;
    if (
      !createAlive.current ||
      confirmedAction.current ||
      !latestCreateAuth.current.isLoaded ||
      !latestCreateAuth.current.isSignedIn ||
      latestCreateAuth.current.sessionId !== sessionId ||
      before.status !== "ready" ||
      before.actor?.id !== actorId ||
      !creationRecovery ||
      !recoveryFrame ||
      !acknowledgedWorkspaceId
    )
      return;
    if (
      select &&
      !before.workspaces.some(
        (workspace) => workspace.id === acknowledgedWorkspaceId,
      )
    )
      return;
    const action = {};
    confirmedAction.current = action;
    setCreatingBusy(true);
    setError("");
    try {
      if (creationRecovery.read() !== recoveryFrame)
        throw Error(
          "Recovery data changed. Review the current workspace creation before continuing.",
        );
      if (select) {
        // Creation is acknowledged and membership verified. This explicit action retires its marker before selection can unmount Settings.
        creationRecovery.clear(recoveryFrame);
        pendingCreateIntent.current = null;
        setCreating(false);
        setNewName("");
        redrawRecovery((n) => n + 1);
        await identity.selectWorkspace(acknowledgedWorkspaceId);
      } else await identity.refresh();
    } catch (cause) {
      const current = identity.current();
      if (
        createAlive.current &&
        confirmedAction.current === action &&
        latestCreateAuth.current.isLoaded &&
        latestCreateAuth.current.isSignedIn &&
        latestCreateAuth.current.sessionId === sessionId &&
        current.actor?.id === actorId &&
        ((current.generation === before.generation &&
          current.selectedWorkspace?.id === before.selectedWorkspace?.id) ||
          (current.generation === before.generation + 2 &&
            current.selectedWorkspace?.id ===
              (select
                ? acknowledgedWorkspaceId
                : before.selectedWorkspace?.id)))
      ) {
        setError(messageOf(cause));
        redrawRecovery((n) => n + 1);
      }
    } finally {
      if (createAlive.current && confirmedAction.current === action) {
        confirmedAction.current = null;
        setCreatingBusy(false);
      }
    }
  };
  const releaseCreateIntent = () => {
    const frame = pendingCreateIntent.current?.frame;
    if (frame && creationRecovery) {
      try {
        creationRecovery.clear(frame);
      } catch (cause) {
        if (
          creationRecovery.frame.raw !== frame.raw &&
          !creationRecovery.frame.unavailable
        ) {
          pendingCreateIntent.current = null;
          abandonCreateAttempt();
        }
        setError(
          cause instanceof Error
            ? cause.message
            : "Recovery data could not be cleared.",
        );
        redrawRecovery((n) => n + 1);
        return false;
      }
    }
    pendingCreateIntent.current = null;
    abandonCreateAttempt();
    redrawRecovery((n) => n + 1);
    return true;
  };
  const create = async () => {
    const intent = identity.current();
    const actorId = intent.actor?.id;
    if (intent.status !== "ready" || !actorId) return;
    const previousAttempt = activeCreateAttempt.current;
    if (previousAttempt && previousAttempt.actorId !== actorId) {
      if (pendingCreateIntent.current === previousAttempt.intent)
        pendingCreateIntent.current = null;
      abandonCreateAttempt();
    }
    const auth = latestCreateAuth.current;
    if (
      activeCreateAttempt.current ||
      preparingCreate.current ||
      !createAlive.current ||
      !auth.isLoaded ||
      !auth.isSignedIn ||
      !auth.sessionId ||
      !creationRecovery ||
      checkedCreationStore !== creationRecovery
    )
      return;
    const normalizedName = newName.trim().normalize("NFC");
    if (!normalizedName) return;
    const preparation = {
      actorId,
      sessionId: auth.sessionId,
      generation: intent.generation,
    };
    preparingCreate.current = preparation;
    setCreatingBusy(true);
    setError("");
    let pending = pendingCreateIntent.current;
    try {
      const frame = creationRecovery.read();
      redrawRecovery((n) => n + 1);
      if ((frame.error || storageIssue) && !withoutRecovery)
        throw Error(frame.error || storageIssue);
      const nameHash = await workspaceNameHash(normalizedName);
      if (
        !createAlive.current ||
        preparingCreate.current !== preparation ||
        latestCreateAuth.current.sessionId !== auth.sessionId ||
        !latestCreateAuth.current.isLoaded ||
        !latestCreateAuth.current.isSignedIn ||
        identity.current().status !== "ready" ||
        identity.current().actor?.id !== actorId ||
        identity.current().generation !== intent.generation
      )
        return;
      if (!withoutRecovery && creationRecovery.read() !== frame)
        throw Error(
          "Recovery data changed. Review the current workspace creation before continuing.",
        );
      if (frame.marker && frame.marker.nameHash !== nameHash)
        throw Error(
          "This name differs from the earlier creation. Enter its exact name or review a separate intent.",
        );
      if (
        !pending ||
        pending.actorId !== actorId ||
        pending.sessionId !== auth.sessionId ||
        pending.normalizedName !== normalizedName
      ) {
        pending = {
          actorId,
          sessionId: auth.sessionId,
          normalizedName,
          operationId: frame.marker?.operationId ?? crypto.randomUUID(),
        };
      }
      if (frame.marker && pending.operationId !== frame.marker.operationId)
        throw Error(
          "Recovery data changed. Review the current workspace creation before continuing.",
        );
      if (!withoutRecovery) {
        try {
          pending.frame = creationRecovery.save(
            {
              protocol: "identity.workspace-create.v1",
              operationId: pending.operationId,
              nameHash,
            },
            frame,
          );
        } catch (cause) {
          setStorageIssue(
            "Workspace creation recovery could not be saved. Retry recovery storage or explicitly continue without reload recovery.",
          );
          throw cause;
        }
      }
      pendingCreateIntent.current = pending;
    } catch (cause) {
      if (
        createAlive.current &&
        preparingCreate.current === preparation &&
        latestCreateAuth.current.isLoaded &&
        latestCreateAuth.current.isSignedIn &&
        latestCreateAuth.current.sessionId === auth.sessionId &&
        identity.current().status === "ready" &&
        identity.current().actor?.id === actorId &&
        identity.current().generation === intent.generation
      ) {
        if (
          pendingCreateIntent.current?.frame &&
          creationRecovery.frame.raw !==
            pendingCreateIntent.current.frame.raw &&
          !creationRecovery.frame.unavailable
        )
          pendingCreateIntent.current = null;
        setError(
          cause instanceof Error
            ? cause.message
            : "Workspace creation recovery is unavailable.",
        );
        redrawRecovery((n) => n + 1);
      }
      return;
    } finally {
      if (preparingCreate.current === preparation) {
        preparingCreate.current = null;
        if (createAlive.current) setCreatingBusy(false);
      }
    }
    if (
      !pending ||
      !createAlive.current ||
      pendingCreateIntent.current !== pending
    )
      return;
    const command = pending;
    const controller = new AbortController();
    const attempt = { actorId, intent: command, controller };
    activeCreateAttempt.current = attempt;
    const isSameAttempt = () =>
      createAlive.current &&
      latestCreateAuth.current.isLoaded &&
      latestCreateAuth.current.isSignedIn &&
      latestCreateAuth.current.sessionId === command.sessionId &&
      activeCreateAttempt.current === attempt &&
      pendingCreateIntent.current === command;
    const isReadyAtGeneration = (generation: number) => {
      const current = identity.current();
      return (
        isSameAttempt() &&
        current.status === "ready" &&
        current.actor?.id === actorId &&
        current.generation === generation
      );
    };
    let expectedGeneration = intent.generation;
    setCreatingBusy(true);
    setError("");
    try {
      const result = await workspaceCreateWithTimeout(
        (signal) =>
          apiFetch<{
            workspace: { id: string; name: string };
          }>("/api/identity/workspaces", {
            method: "POST",
            signal,
            body: JSON.stringify({
              name: normalizedName,
              operationId: command.operationId,
            }),
          }),
        controller,
      );
      if (!result.workspace?.id || typeof result.workspace.name !== "string")
        throw Error(
          "The workspace creation response could not be verified. Retry the exact request.",
        );
      if (!isReadyAtGeneration(expectedGeneration)) return;
      // Retain the verified result before refresh can unmount this component.
      if (command.frame?.marker) {
        command.frame = creationRecovery.save(
          {
            ...command.frame.marker,
            acknowledgedWorkspaceId: result.workspace.id,
          },
          command.frame,
        );
      }
      const refresh = identity.refresh();
      expectedGeneration = intent.generation + 2;
      await refresh;
      if (!isSameAttempt()) return;
      const afterRefresh = identity.current();
      if (afterRefresh.generation !== expectedGeneration) return;
      if (afterRefresh.status !== "ready" || afterRefresh.actor?.id !== actorId)
        throw new Error(
          "The workspace was created, but your account could not be refreshed. Try again to finish selecting it.",
        );
      if (result.workspace?.id) {
        const beforeSelection = afterRefresh;
        if (beforeSelection.selectedWorkspace?.id !== result.workspace.id) {
          if (
            !beforeSelection.workspaces.some(
              (workspace) => workspace.id === result.workspace.id,
            )
          )
            throw new Error(
              "The workspace was created, but is not available to select yet. Refresh and try again.",
            );
          expectedGeneration = beforeSelection.generation + 2;
          await identity.selectWorkspace(result.workspace.id);
          if (!isReadyAtGeneration(expectedGeneration)) return;
        }
      }
      if (!isSameAttempt()) return;
      const afterSelection = identity.current();
      if (
        afterSelection.status !== "ready" ||
        afterSelection.actor?.id !== actorId
      )
        return;
      if (
        result.workspace?.id &&
        afterSelection.selectedWorkspace?.id !== result.workspace.id
      )
        return;
      if (command.frame) creationRecovery.clear(command.frame);
      pendingCreateIntent.current = null;
      redrawRecovery((n) => n + 1);
      setCreating(false);
      setNewName("");
      notify("Workspace created.");
    } catch (cause) {
      if (isSameAttempt()) {
        const current = identity.current();
        const sameReadyActor =
          current.status === "ready" &&
          current.actor?.id === actorId &&
          current.generation === expectedGeneration;
        const failedOwnRefresh =
          current.status === "error" &&
          current.actor === null &&
          current.generation === expectedGeneration;
        const failedOwnSelectionRefresh =
          current.status === "loading" &&
          current.actor === null &&
          current.generation === expectedGeneration;
        if (sameReadyActor || failedOwnRefresh || failedOwnSelectionRefresh) {
          setError(messageOf(cause));
          if (
            command.frame &&
            creationRecovery.frame.raw !== command.frame.raw &&
            !creationRecovery.frame.unavailable
          ) {
            pendingCreateIntent.current = null;
            redrawRecovery((n) => n + 1);
          }
        }
      }
    } finally {
      if (activeCreateAttempt.current === attempt) {
        activeCreateAttempt.current = null;
        setCreatingBusy(false);
      }
    }
  };
  return (
    <>
      {error && <p role="alert">{error}</p>}
      <section className="surface section-space">
        <h2 className="label">Your workspaces</h2>
        {identity.status === "loading" ? (
          <p role="status">Loading workspaces…</p>
        ) : identity.workspaces.length ? (
          identity.workspaces.map((w) => (
            <InfoRow
              key={w.id}
              title={w.name}
              description={`${w.role === "owner" ? "Owner" : "Member"} · Joined ${new Date(w.joinedAt).toLocaleDateString()}`}
            >
              <Button
                disabled={identity.selectedWorkspace?.id === w.id}
                onClick={async () => {
                  try {
                    await identity.selectWorkspace(w.id);
                    notify(`Switched to ${w.name}.`);
                  } catch (cause) {
                    setError(messageOf(cause));
                  }
                }}
              >
                {identity.selectedWorkspace?.id === w.id
                  ? "Current workspace"
                  : "Switch"}
              </Button>
            </InfoRow>
          ))
        ) : (
          <Empty
            title="No workspaces"
            description="An invitation or workspace membership will appear here."
          />
        )}
      </section>
      {identity.selectedWorkspace && (
        <section className="surface section-space">
          <h2 className="label">Workspace details</h2>
          <InfoRow
            title={
              editing
                ? name
                : (currentDetail?.name ?? identity.selectedWorkspace.name)
            }
            description={
              identity.selectedWorkspace.role === "owner"
                ? "Only the owner can rename this workspace."
                : "Only the workspace owner can rename it."
            }
          >
            {identity.selectedWorkspace.role === "owner" && (
              <Button
                disabled={!detailsReady || busy}
                onClick={() => {
                  if (!detailsReady || !currentDetail) return;
                  setName(currentDetail.name);
                  setEditingScope(scopeKey);
                }}
              >
                Rename
              </Button>
            )}
          </InfoRow>
          {editing && (
            <form
              onSubmit={(e) => {
                e.preventDefault();
                void save();
              }}
            >
              <label>
                Workspace name
                <input
                  value={name}
                  maxLength={80}
                  onChange={(e) => setName(e.target.value)}
                  required
                />
              </label>
              <Button type="submit" className="dark" disabled={busy}>
                Save name
              </Button>
              <Button onClick={() => setEditingScope(null)}>Cancel</Button>
            </form>
          )}
        </section>
      )}
      <section className="surface section-space">
        <h2 className="label">Create a workspace</h2>
        <p>A new workspace starts with you as its owner.</p>
        {(recoveredCreation || recoveryProblem) && (
          <section aria-label="Workspace creation recovery">
            <p role="status">
              {acknowledgedWorkspaceId
                ? "Earlier workspace creation is confirmed. Refresh membership and explicitly select it to continue."
                : recoveredCreation
                  ? "Earlier workspace creation is unresolved. Enter its exact name and explicitly retry the same request."
                  : recoveryFrame?.error || storageIssue}
            </p>
            <p>
              {acknowledgedWorkspaceId
                ? "The confirmed creation has used a permanent Pilot workspace slot. Current membership is required to select it."
                : "The earlier request may still finish and permanently use a Pilot workspace slot. A workspace with the same name does not confirm its outcome."}
            </p>
            {acknowledgedWorkspaceId && (
              <>
                <Button
                  disabled={creatingBusy}
                  onClick={() => void recoverConfirmed(false)}
                >
                  Refresh workspace membership
                </Button>
                {confirmedMembership && (
                  <Button
                    disabled={creatingBusy}
                    onClick={() => void recoverConfirmed(true)}
                  >
                    Select confirmed workspace
                  </Button>
                )}
              </>
            )}
            <Button
              onClick={() => {
                creationRecovery?.read();
                setStorageIssue("");
                setReviewedCreation(null);
                redrawRecovery((n) => n + 1);
              }}
            >
              Retry recovery storage
            </Button>
            <label>
              <input
                type="checkbox"
                checked={reviewedCreation === recoveryFrame}
                onChange={(e) =>
                  setReviewedCreation(
                    e.target.checked ? (recoveryFrame ?? null) : null,
                  )
                }
              />
              I understand a separate creation may duplicate the earlier
              workspace and use another permanent slot
            </label>
            <Button
              disabled={creatingBusy || reviewedCreation !== recoveryFrame}
              onClick={() => {
                if (
                  !creationRecovery ||
                  !recoveryFrame ||
                  reviewedCreation !== recoveryFrame ||
                  !createAlive.current ||
                  !latestCreateAuth.current.isLoaded ||
                  !latestCreateAuth.current.isSignedIn ||
                  latestCreateAuth.current.sessionId !== createAuth.sessionId ||
                  identity.current().status !== "ready" ||
                  identity.current().actor?.id !== actorId
                )
                  return;
                try {
                  if (
                    !recoveryFrame.unavailable &&
                    creationRecovery.read() !== recoveryFrame
                  )
                    throw Error(
                      "Recovery data changed. Review the current workspace creation before continuing.",
                    );
                  if (
                    recoveryFrame.unavailable ||
                    (storageIssue && recoveryFrame.raw === null)
                  )
                    setWithoutRecovery(true);
                  else creationRecovery.clear(recoveryFrame);
                  pendingCreateIntent.current = null;
                  abandonCreateAttempt();
                  setReviewedCreation(null);
                  setStorageIssue("");
                  setError("");
                  setCreating(true);
                  redrawRecovery((n) => n + 1);
                } catch (cause) {
                  setError(
                    cause instanceof Error
                      ? cause.message
                      : "Recovery data could not be cleared.",
                  );
                  setReviewedCreation(null);
                  redrawRecovery((n) => n + 1);
                }
              }}
            >
              Start a separate workspace after review
            </Button>
          </section>
        )}
        {withoutRecovery && (
          <p role="status">
            Reload recovery is unavailable for this separate intent. Keep this
            page open for an exact retry.
          </p>
        )}
        {pendingCreateIntent.current && (
          <p role="status">
            Changing the name or choosing Cancel starts a separate intent. The
            earlier creation may still finish and use a permanent Pilot slot.
          </p>
        )}
        {creating ? (
          <form
            onSubmit={(e) => {
              e.preventDefault();
              void create();
            }}
          >
            <label>
              Name
              <input
                value={newName}
                maxLength={80}
                onChange={(e) => {
                  const nextName = e.target.value;
                  if (preparingCreate.current) abandonCreateAttempt();
                  if (
                    pendingCreateIntent.current &&
                    pendingCreateIntent.current.normalizedName !==
                      nextName.trim().normalize("NFC")
                  ) {
                    if (!releaseCreateIntent()) return;
                  }
                  setNewName(nextName);
                }}
                required
              />
            </label>
            <Button
              type="submit"
              className="dark"
              disabled={
                creatingBusy ||
                !!acknowledgedWorkspaceId ||
                recoveryProblem ||
                !createAuth.isLoaded ||
                !createAuth.isSignedIn ||
                !createAuth.sessionId ||
                checkedCreationStore !== creationRecovery
              }
            >
              {recoveredCreation
                ? "Retry earlier workspace creation"
                : "Create workspace"}
            </Button>
            <Button
              onClick={() => {
                if (!releaseCreateIntent()) return;
                setNewName("");
                setCreating(false);
              }}
            >
              Cancel
            </Button>
          </form>
        ) : (
          <Button onClick={() => setCreating(true)}>New workspace</Button>
        )}
      </section>
    </>
  );
}

export function IdentityMembers({
  notify,
}: {
  notify: (message: string) => void;
}) {
  const identity = useWorkspace();
  const owner = identity.selectedWorkspace?.role === "owner";
  const { request } = useWorkspaceApi();
  const auth = useAuth();
  const currentLeaveAuth = useRef(auth);
  currentLeaveAuth.current = auth;
  const leaveScopeKey = (current: typeof identity, session: typeof auth) =>
    JSON.stringify([
      current.status,
      current.actor?.id,
      current.selectedWorkspace?.id,
      current.selectedWorkspace?.name,
      current.selectedWorkspace?.role,
      current.generation,
      session.sessionId,
      Boolean(session.isLoaded && session.isSignedIn),
    ]);
  const leaveScope = leaveScopeKey(identity, auth);
  const leaveFrame = useRef({ scope: leaveScope });
  if (leaveFrame.current.scope !== leaveScope)
    leaveFrame.current = { scope: leaveScope };
  const leaveAlive = useRef(true);
  const leaveRunning = useRef<object | null>(null);
  const [leaveConfirmation, setLeaveConfirmation] = useState<{
    frame: typeof leaveFrame.current;
    name: string;
  } | null>(null);
  const [leavePending, setLeavePending] = useState<object | null>(null);
  const [leaveError, setLeaveError] = useState<{
    frame: object;
    message: string;
  } | null>(null);
  const leaveIsCurrent = (frame: typeof leaveFrame.current) => {
    const current = identity.current();
    return (
      leaveAlive.current &&
      leaveFrame.current === frame &&
      current.status === "ready" &&
      Boolean(current.actor && current.selectedWorkspace) &&
      current.selectedWorkspace?.role === "member" &&
      Boolean(
        currentLeaveAuth.current.isLoaded &&
          currentLeaveAuth.current.isSignedIn &&
          currentLeaveAuth.current.sessionId,
      ) &&
      leaveScopeKey(current, currentLeaveAuth.current) === frame.scope
    );
  };
  const visibleLeave =
    leaveConfirmation?.frame === leaveFrame.current &&
    leaveIsCurrent(leaveConfirmation.frame)
      ? leaveConfirmation
      : null;
  const leaving = leavePending === leaveFrame.current;
  useEffect(() => {
    leaveAlive.current = true;
    return () => {
      leaveAlive.current = false;
    };
  }, []);
  const roster = useWorkspacePage<Member>("/members");
  const invitations = useWorkspacePage<Invitation>("/invitations", owner);
  const [email, setEmail] = useState("");
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState("");
  const [confirm, setConfirm] = useState<Member | null>(null);
  const [version, setVersion] = useState(1);
  useEffect(() => {
    if (!owner) return;
    let live = true;
    request<{ version: number }>(path(""))
      .then((r) => {
        if (live) setVersion(r.version);
      })
      .catch(() => {});
    return () => {
      live = false;
    };
  }, [owner, request]);
  const invite = async (e: React.FormEvent) => {
    e.preventDefault();
    setBusy(true);
    setError("");
    try {
      const r = await request<{
        outcome: string;
        invitation: Invitation | null;
      }>(path("/invitations"), {
        method: "POST",
        body: JSON.stringify({ email }),
      });
      setEmail("");
      invitations.refresh();
      notify(
        r.outcome === "already_member"
          ? "That person is already a workspace member."
          : r.outcome === "existing_pending"
            ? "An invitation is already pending."
            : "Invitation queued. Delivery is not confirmed yet.",
      );
    } catch (cause) {
      setError(messageOf(cause));
    } finally {
      setBusy(false);
    }
  };
  const remove = async (member: Member) => {
    setBusy(true);
    setError("");
    try {
      await request(path(`/members/${encodeURIComponent(member.userId)}`), {
        method: "DELETE",
        body: "{}",
      });
      setConfirm(null);
      roster.refresh();
      notify("Member removed.");
    } catch (cause) {
      setError(messageOf(cause));
    } finally {
      setBusy(false);
    }
  };
  const transfer = async (member: Member) => {
    setBusy(true);
    setError("");
    try {
      await request(path("/transfer"), {
        method: "POST",
        body: JSON.stringify({ targetUserId: member.userId, version }),
      });
      await identity.refresh();
      roster.refresh();
      setConfirm(null);
      notify("Ownership transferred.");
    } catch (cause) {
      setError(messageOf(cause));
    } finally {
      setBusy(false);
    }
  };
  const leave = async () => {
    const confirmation = visibleLeave;
    if (
      !confirmation ||
      !leaveIsCurrent(confirmation.frame) ||
      leaveRunning.current === confirmation.frame
    )
      return;
    leaveRunning.current = confirmation.frame;
    setLeavePending(confirmation.frame);
    setLeaveError(null);
    try {
      await request(path("/leave"), { method: "POST", body: "{}" });
      if (!leaveIsCurrent(confirmation.frame)) return;
      setLeaveConfirmation(null);
      notify("You left the workspace.");
      await identity.refresh();
    } catch (cause) {
      if (leaveIsCurrent(confirmation.frame))
        setLeaveError({ frame: confirmation.frame, message: messageOf(cause) });
    } finally {
      if (leaveRunning.current === confirmation.frame)
        leaveRunning.current = null;
      if (leaveIsCurrent(confirmation.frame)) setLeavePending(null);
    }
  };
  return (
    <>
      {error && <p role="alert">{error}</p>}
      {leaveError?.frame === leaveFrame.current &&
        leaveIsCurrent(leaveFrame.current) &&
        leaveError.message && <p role="alert">{leaveError.message}</p>}
      <section className="surface section-space">
        <h2 className="label">People</h2>
        {roster.status === "loading" ? (
          <p role="status">Loading members…</p>
        ) : roster.status === "error" ? (
          <p role="alert">{roster.error}</p>
        ) : roster.items.length ? (
          roster.items.map((m) => (
            <InfoRow
              key={m.userId}
              title={m.displayName || m.email || "Account"}
              description={`${m.email ?? "Email unavailable"} · Joined ${new Date(m.joinedAt).toLocaleDateString()}`}
            >
              <span className="tag">
                {m.role === "owner" ? "Owner" : "Member"}
              </span>
              {m.userId === identity.actor?.id && (
                <span className="tag">You</span>
              )}
              {owner && m.role !== "owner" && (
                <>
                  <Button onClick={() => setConfirm(m)}>
                    Transfer ownership
                  </Button>
                  <Button className="danger" onClick={() => setConfirm(m)}>
                    Remove
                  </Button>
                </>
              )}
            </InfoRow>
          ))
        ) : (
          <Empty
            title="No members yet"
            description="Members appear here after accepting an invitation."
          />
        )}
        {roster.cursor && (
          <Button onClick={() => void roster.loadMore()}>
            Load more members
          </Button>
        )}
        {!owner && (
          <Button
            className="danger"
            onClick={() => {
              const frame = leaveFrame.current;
              if (!leaveIsCurrent(frame)) return;
              setLeaveError(null);
              setLeaveConfirmation({
                frame,
                name: identity.selectedWorkspace?.name ?? "this workspace",
              });
            }}
            disabled={busy || leaving || !leaveIsCurrent(leaveFrame.current)}
          >
            Leave workspace
          </Button>
        )}
      </section>
      {owner && (
        <section className="surface section-space">
          <h2 className="label">Invite someone</h2>
          <p>
            Invitations expire after 14 days. Queued means the delivery worker
            has not confirmed delivery.
          </p>
          <form className="inline" onSubmit={(e) => void invite(e)}>
            <input
              type="email"
              required
              maxLength={254}
              placeholder="name@company.com"
              aria-label="Invite email"
              value={email}
              onChange={(e) => setEmail(e.target.value)}
            />
            <Button type="submit" disabled={busy || !email} className="dark">
              Send invitation
            </Button>
          </form>
          <h3>Invitations</h3>
          {invitations.status === "loading" ? (
            <p role="status">Loading invitations…</p>
          ) : invitations.status === "error" ? (
            <p role="alert">{invitations.error}</p>
          ) : invitations.items.length ? (
            invitations.items.map((i) => (
              <InfoRow
                key={i.id}
                title={i.email}
                description={`Expires ${new Date(i.expiresAt).toLocaleDateString()} · Delivery: ${i.deliveryStatus}`}
              >
                <span className="tag">{i.status}</span>
                {i.status === "pending" && (
                  <>
                    <Button
                      disabled={busy}
                      onClick={async () => {
                        setBusy(true);
                        setError("");
                        try {
                          const r = await request<{
                            possibleDuplicate: boolean;
                          }>(path(`/invitations/${i.id}/resend`), {
                            method: "POST",
                            body: "{}",
                          });
                          invitations.refresh();
                          notify(
                            r.possibleDuplicate
                              ? "Invitation requeued. The earlier delivery outcome is uncertain; the recipient may receive more than one email."
                              : "Invitation requeued. Delivery is not confirmed yet.",
                          );
                        } catch (cause) {
                          setError(messageOf(cause));
                        } finally {
                          setBusy(false);
                        }
                      }}
                    >
                      Resend
                    </Button>
                    <Button
                      className="danger"
                      disabled={busy}
                      onClick={async () => {
                        setBusy(true);
                        try {
                          await request(path(`/invitations/${i.id}/revoke`), {
                            method: "POST",
                            body: "{}",
                          });
                          invitations.refresh();
                          notify("Invitation revoked.");
                        } catch (cause) {
                          setError(messageOf(cause));
                        } finally {
                          setBusy(false);
                        }
                      }}
                    >
                      Revoke
                    </Button>
                  </>
                )}
              </InfoRow>
            ))
          ) : (
            <Empty
              title="No invitations"
              description="Invitations you send will be listed here."
            />
          )}
          {invitations.error && invitations.status === "ready" && (
            <p role="alert">{invitations.error}</p>
          )}
          {invitations.cursor && (
            <Button
              disabled={invitations.loadingMore}
              onClick={() => void invitations.loadMore()}
            >
              {invitations.loadingMore
                ? "Loading invitations…"
                : "Load more invitations"}
            </Button>
          )}
        </section>
      )}
      {visibleLeave && (
        <Modal
          title="Leave workspace"
          onClose={() => {
            if (!leaving) setLeaveConfirmation(null);
          }}
        >
          <p>
            Leave {visibleLeave.name}? You will lose access to this workspace.
          </p>
          <div className="modal-actions">
            <Button
              className="danger"
              disabled={leaving}
              onClick={() => void leave()}
            >
              {leaving ? "Leaving…" : "Confirm leave"}
            </Button>
            <Button
              disabled={leaving}
              onClick={() => setLeaveConfirmation(null)}
            >
              Cancel
            </Button>
          </div>
        </Modal>
      )}
      {confirm && (
        <Modal title="Manage workspace member" onClose={() => setConfirm(null)}>
          <p>
            Choose whether to transfer workspace ownership to{" "}
            {confirm.displayName || confirm.email || "this member"}, or remove
            them from this workspace.
          </p>
          <div className="modal-actions">
            <Button onClick={() => void transfer(confirm)} disabled={busy}>
              Transfer ownership
            </Button>
            <Button
              className="danger"
              onClick={() => void remove(confirm)}
              disabled={busy}
            >
              Remove member
            </Button>
            <Button onClick={() => setConfirm(null)}>Cancel</Button>
          </div>
        </Modal>
      )}
    </>
  );
}

export function IdentityActivity() {
  const events = useWorkspacePage<Event>("/audit");
  return (
    <section className="surface field-list" aria-live="polite">
      {events.status === "loading" ? (
        <p role="status">Loading workspace activity…</p>
      ) : events.status === "error" ? (
        <p role="alert">{events.error}</p>
      ) : events.items.length ? (
        events.items.map((item) => (
          <article className="activity-row" key={item.id}>
            <div>
              <strong>{item.action.replaceAll(".", " ")}</strong>
              <p>
                {item.targetType} ·{" "}
                {item.actor?.displayName ||
                  (item.actorKind === "system" ? "System" : "Workspace member")}
              </p>
            </div>
            <time dateTime={item.createdAt}>
              {new Date(item.createdAt).toLocaleString()}
            </time>
          </article>
        ))
      ) : (
        <Empty
          title="No workspace activity yet"
          description="Workspace changes will appear here when recorded."
        />
      )}
      {events.error && events.status === "ready" && (
        <p role="alert">{events.error}</p>
      )}
      {events.cursor && (
        <Button onClick={() => void events.loadMore()}>
          Load more activity
        </Button>
      )}
    </section>
  );
}

const TIMEZONES = [
  "Australia/Sydney",
  "Australia/Perth",
  "Pacific/Auckland",
  "Europe/London",
  "America/New_York",
  "America/Los_Angeles",
  "UTC",
];
const REGIONS: Record<string, string> = {
  AU: "Australia",
  NZ: "New Zealand",
  GB: "United Kingdom",
  US: "United States",
  CA: "Canada",
  SG: "Singapore",
  IN: "India",
};
export function IdentityLanguage() {
  const state = useIdentityPreferenceState();
  return (
    <section className="surface">
      <h2 className="label">Workspace language</h2>
      <p>
        Writing-language preference for new content in this workspace. Each
        content tool has its own supported languages.
      </p>
      <p className="muted">
        Workspace members can choose this preference. Changing it does not
        rewrite existing content.
      </p>
      {!state.hasWorkspace ? (
        <p role="status">Choose a workspace to load its language preference.</p>
      ) : !state.ready ? (
        <p role="status">Sign in to load workspace language.</p>
      ) : (
        state.data && (
          <>
            <label htmlFor="identity-language">Language</label>
            <select
              id="identity-language"
              value={state.data.workspace.language}
              disabled={state.disabled}
              onChange={(event) =>
                void state.mutate({
                  kind: "language",
                  value: event.target.value,
                  label: "Language",
                })
              }
            >
              {LANGUAGES.map((item) => (
                <option key={item}>{item}</option>
              ))}
            </select>
          </>
        )
      )}
      <PreferenceRecovery state={state} />
    </section>
  );
}
export function IdentityNotifications() {
  const state = useIdentityPreferenceState();
  const data = state.data;
  return (
    <>
      {!state.hasWorkspace ? (
        <p role="status">
          Choose a workspace to load notification preferences.
        </p>
      ) : !state.ready ? (
        <p role="status">Sign in to load notification preferences.</p>
      ) : (
        data && (
          <fieldset
            disabled={state.disabled}
            aria-label="Notification preference controls"
            style={{ border: 0, padding: 0 }}
          >
            <section className="settings-section">
              <h2 className="label">This workspace</h2>
              <p>
                Preference intent only. Email delivery is not confirmed by
                saving these settings.
                {!state.owner
                  ? " Only the workspace owner can change these settings."
                  : ""}
              </p>
              <div className="surface field-list">
                {(
                  [
                    ["All notification email", "notificationEmailEnabled"],
                    ["Failed posts", "failedPosts"],
                    ["Disclosure review", "disclosureReview"],
                  ] as const
                ).map(([label, key]) => (
                  <InfoRow
                    key={key}
                    title={label}
                    description={
                      key === "notificationEmailEnabled"
                        ? "Email preference for workspace notifications."
                        : "Workspace notification preference."
                    }
                  >
                    {state.owner ? (
                      <Toggle
                        label={label}
                        value={data.workspace[key]}
                        onChange={(value) =>
                          void state.mutate({
                            kind: "workspace",
                            key,
                            value,
                            label,
                          })
                        }
                      />
                    ) : (
                      <span className="tag">Owner only</span>
                    )}
                  </InfoRow>
                ))}
              </div>
            </section>
            <section className="settings-section">
              <h2 className="label">Your notifications</h2>
              <p>
                Saved for your account in this workspace. Delivery depends on
                configured notification services.
              </p>
              <div className="surface field-list">
                {(
                  [
                    ["Content ready to review", "readyToReview"],
                    ["Daily digest", "dailyDigest"],
                    ["Urgent decisions", "urgentDecisions"],
                    ["Unfinished work", "unfinishedWork"],
                    ["Usage cap", "usageCap"],
                    ["Social accounts", "socialAccounts"],
                  ] as const
                ).map(([label, key]) => (
                  <InfoRow
                    key={key}
                    title={label}
                    description="Notification preference for you in this workspace."
                  >
                    <Toggle
                      label={label}
                      value={data.member[key]}
                      onChange={(value) =>
                        void state.mutate({ kind: "member", key, value, label })
                      }
                    />
                  </InfoRow>
                ))}
              </div>
            </section>
          </fieldset>
        )
      )}
      <PreferenceRecovery state={state} />
    </>
  );
}

export function IdentityProfilePreferences() {
  const identity = useWorkspace();
  const actorId = identity.actor?.id ?? null;
  const [timezone, setTimezone] = useState("UTC");
  const [region, setRegion] = useState("");
  const [version, setVersion] = useState(identity.preferenceVersion);
  const [error, setError] = useState("");
  const [busy, setBusy] = useState(false);
  const [loaded, setLoaded] = useState(false);
  useEffect(() => {
    if (!actorId) {
      setError("Sign in to edit your account preferences.");
      setLoaded(false);
      return;
    }
    let live = true;
    setLoaded(false);
    setError("");
    apiFetch<{
      actor: { timezone: string; region: string | null };
      preferenceVersion: number;
    }>("/api/identity/me")
      .then((r) => {
        if (live) {
          setTimezone(r.actor.timezone);
          setRegion(r.actor.region ?? "");
          setVersion(r.preferenceVersion);
          setLoaded(true);
        }
      })
      .catch((e) => {
        if (live) {
          setError(messageOf(e));
          setLoaded(false);
        }
      });
    return () => {
      live = false;
    };
  }, [actorId]);
  const save = async (key: "timezone" | "region", value: string) => {
    const started = identity.current();
    const actorId = started.actor?.id;
    const generation = started.generation;
    setBusy(true);
    setError("");
    try {
      const r = await apiFetch<{ preferences: { version: number } }>(
        "/api/identity/me/preferences",
        {
          method: "PATCH",
          body: JSON.stringify({ version, [key]: value || null }),
        },
      );
      const current = identity.current();
      if (
        !actorId ||
        current.actor?.id !== actorId ||
        current.generation !== generation
      )
        throw new DOMException("Account context changed.", "AbortError");
      identity.updatePreferenceVersion(r.preferences.version);
      setVersion(r.preferences.version);
      if (key === "timezone") setTimezone(value);
      else setRegion(value);
    } catch (e) {
      setError(messageOf(e));
    } finally {
      setBusy(false);
    }
  };
  return (
    <section className="surface section-space">
      <h2 className="label">Preferences</h2>
      <p>Your timezone and business region are saved to your account.</p>
      {!loaded && (
        <p role={error ? "alert" : "status"}>
          {error || "Loading account preferences…"}
        </p>
      )}
      <label htmlFor="identity-timezone">Timezone</label>
      <select
        id="identity-timezone"
        value={timezone}
        disabled={!loaded || busy}
        onChange={(e) => void save("timezone", e.target.value)}
      >
        {TIMEZONES.map((zone) => (
          <option key={zone} value={zone}>
            {zone.replaceAll("_", " ")}
          </option>
        ))}
      </select>
      <label htmlFor="identity-region">Region</label>
      <select
        id="identity-region"
        value={region}
        disabled={!loaded || busy}
        onChange={(e) => void save("region", e.target.value)}
      >
        <option value="">Not set</option>
        {Object.entries(REGIONS).map(([code, label]) => (
          <option key={code} value={code}>
            {label}
          </option>
        ))}
      </select>
      {busy && <p role="status">Saving…</p>}
      {error && <p role="alert">{error}</p>}
    </section>
  );
}

export function InvitationAcceptance() {
  const identity = useWorkspace();
  const [state, setState] = useState<
    "loading" | "ready" | "submitting" | "accepted" | "error"
  >("loading");
  const [error, setError] = useState("");
  const [token, setToken] = useState("");
  const capturedToken = useRef<string | null>(null);
  useLayoutEffect(() => {
    if (capturedToken.current !== null) return;
    const value =
      new URLSearchParams(window.location.hash.slice(1)).get("token") ?? "";
    capturedToken.current = value;
    window.history.replaceState(
      null,
      "",
      `${window.location.pathname}${window.location.search}`,
    );
    setToken(value);
    setState(value ? "ready" : "error");
    if (!value)
      setError(
        "This invitation link is incomplete. Ask the workspace owner to send a new invitation.",
      );
  }, []);
  const accept = async () => {
    const started = identity.current();
    const actorId = started.actor?.id;
    const generation = started.generation;
    setState("submitting");
    setError("");
    try {
      if (started.status !== "ready" || !actorId)
        throw new Error("Sign in and wait for workspace access to load first.");
      const result = await apiFetch<{
        workspaceId: string;
        membershipActive: boolean;
      }>("/api/identity/invitations/accept", {
        method: "POST",
        body: JSON.stringify({ token }),
      });
      const current = identity.current();
      if (current.actor?.id !== actorId || current.generation !== generation)
        throw new DOMException("Account context changed.", "AbortError");
      if (!result.membershipActive) {
        await identity.refresh();
        if (identity.current().actor?.id !== actorId)
          throw new DOMException("Account context changed.", "AbortError");
        throw new Error(
          "The invitation did not activate workspace access. Ask the owner to review it.",
        );
      }
      await identity.refresh();
      const refreshed = identity.current();
      if (
        refreshed.actor?.id !== actorId ||
        refreshed.status !== "ready" ||
        !refreshed.workspaces.some(
          (workspace) => workspace.id === result.workspaceId,
        )
      )
        throw new Error(
          "Your workspace access could not be refreshed. Retry after signing in again.",
        );
      setState("accepted");
    } catch (e) {
      if (e instanceof Error && e.name === "AbortError") {
        setError("");
        setState("ready");
        return;
      }
      setError(messageOf(e));
      setState("error");
    }
  };
  return (
    <main className="main-panel">
      <section className="surface section-space">
        <h1>Join a workspace</h1>
        {state === "loading" ? (
          <p role="status">Securing invitation link…</p>
        ) : state === "accepted" ? (
          <>
            <p>Invitation accepted. Your workspace access is ready.</p>
            <a href="/home">Continue to Pitstop</a>
          </>
        ) : !token ? (
          <p role="alert">{error}</p>
        ) : identity.status === "signed_out" ? (
          <>
            <p>
              Sign in to the account with the verified email address that
              received this invitation.
            </p>
            <SignInButton mode="modal">
              <button type="button" className="button">
                Sign in to accept invitation
              </button>
            </SignInButton>
          </>
        ) : identity.status === "loading" ? (
          <p role="status">Loading your workspace access before accepting…</p>
        ) : identity.status === "error" ? (
          <>
            <p role="alert">Your workspace access could not be loaded.</p>
            <Button onClick={() => void identity.refresh()}>Retry</Button>
          </>
        ) : (
          <>
            <p>
              Accept this invitation using the signed-in account with the
              matching verified email address.
            </p>
            {error && <p role="alert">{error}</p>}
            <Button
              disabled={state === "submitting"}
              onClick={() => void accept()}
            >
              {state === "submitting"
                ? "Accepting…"
                : state === "error"
                  ? "Try again"
                  : "Accept invitation"}
            </Button>
          </>
        )}
      </section>
    </main>
  );
}
