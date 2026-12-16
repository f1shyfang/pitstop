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
  const pendingCreateIntent = useRef<{
    actorId: string;
    normalizedName: string;
    operationId: string;
  } | null>(null);
  const activeCreateAttempt = useRef<{
    actorId: string;
    intent: NonNullable<typeof pendingCreateIntent.current>;
  } | null>(null);
  const abandonCreateAttempt = useCallback(() => {
    if (!activeCreateAttempt.current) return;
    activeCreateAttempt.current = null;
    setCreatingBusy(false);
  }, []);
  useEffect(() => {
    if (identity.status === "signed_out") {
      pendingCreateIntent.current = null;
      abandonCreateAttempt();
      return;
    }
    if (identity.status !== "ready" || !actorId) return;
    if (pendingCreateIntent.current?.actorId !== actorId)
      pendingCreateIntent.current = null;
    const active = activeCreateAttempt.current;
    if (active && active.actorId !== actorId) abandonCreateAttempt();
  }, [abandonCreateAttempt, actorId, identity.status]);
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
    if (activeCreateAttempt.current) return;
    const normalizedName = newName.trim().normalize("NFC");
    if (!normalizedName) return;
    let pending = pendingCreateIntent.current;
    if (
      !pending ||
      pending.actorId !== actorId ||
      pending.normalizedName !== normalizedName
    ) {
      pending = {
        actorId,
        normalizedName,
        operationId: crypto.randomUUID(),
      };
      pendingCreateIntent.current = pending;
    }
    const attempt = { actorId, intent: pending };
    activeCreateAttempt.current = attempt;
    const isSameAttempt = () =>
      activeCreateAttempt.current === attempt &&
      pendingCreateIntent.current === pending;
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
      const result = await apiFetch<{
        workspace: { id: string; name: string };
      }>("/api/identity/workspaces", {
        method: "POST",
        body: JSON.stringify({
          name: normalizedName,
          operationId: pending.operationId,
        }),
      });
      if (!isReadyAtGeneration(expectedGeneration)) return;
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
      pendingCreateIntent.current = null;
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
        if (sameReadyActor || failedOwnRefresh || failedOwnSelectionRefresh)
          setError(messageOf(cause));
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
                  if (
                    pendingCreateIntent.current &&
                    pendingCreateIntent.current.normalizedName !==
                      nextName.trim().normalize("NFC")
                  ) {
                    pendingCreateIntent.current = null;
                    abandonCreateAttempt();
                  }
                  setNewName(nextName);
                }}
                required
              />
            </label>
            <Button type="submit" className="dark" disabled={creatingBusy}>
              Create workspace
            </Button>
            <Button
              onClick={() => {
                pendingCreateIntent.current = null;
                abandonCreateAttempt();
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
  const identity = useWorkspace();
  const selectedWorkspaceId = identity.selectedWorkspace?.id ?? null;
  const { request } = useWorkspaceApi();
  const [language, setLanguage] = useState("English");
  const [workspaceVersion, setWorkspaceVersion] = useState(1);
  const [busy, setBusy] = useState(false);
  const [loaded, setLoaded] = useState(false);
  const [error, setError] = useState("");
  useEffect(() => {
    if (!selectedWorkspaceId) {
      setLoaded(false);
      return;
    }
    let live = true;
    setLoaded(false);
    setError("");
    request<{ workspace: { language: string; version: number } }>(
      path("/preferences"),
    )
      .then((r) => {
        if (live) {
          setLanguage(r.workspace.language);
          setWorkspaceVersion(r.workspace.version);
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
  }, [selectedWorkspaceId, request]);
  const save = async (value: string) => {
    setBusy(true);
    setError("");
    try {
      const r = await request<{ workspace: { version: number } }>(
        path("/preferences"),
        {
          method: "PATCH",
          body: JSON.stringify({ workspaceVersion, language: value }),
        },
      );
      setWorkspaceVersion(r.workspace.version);
      setLanguage(value);
    } catch (e) {
      setError(messageOf(e));
    } finally {
      setBusy(false);
    }
  };
  return (
    <section className="surface">
      <h2 className="label">Workspace language</h2>
      <p>Language Guido uses for new posts in this workspace.</p>
      <p className="muted">
        Workspace members can choose the language used for new posts.
      </p>
      {!selectedWorkspaceId ? (
        <p role="status">Choose a workspace to load its language preference.</p>
      ) : !loaded ? (
        <p role="status">Loading workspace language…</p>
      ) : (
        <>
          <label htmlFor="identity-language">Language</label>
          <select
            id="identity-language"
            value={language}
            disabled={busy}
            onChange={(e) => void save(e.target.value)}
          >
            {[
              "English",
              "Arabic",
              "Chinese",
              "Dutch",
              "French",
              "German",
              "Hindi",
              "Indonesian",
              "Italian",
              "Japanese",
              "Korean",
              "Portuguese",
              "Spanish",
              "Thai",
              "Turkish",
              "Vietnamese",
            ].map((item) => (
              <option key={item}>{item}</option>
            ))}
          </select>
        </>
      )}
      {error && <p role="alert">{error}</p>}
      {busy && <p role="status">Saving…</p>}
    </section>
  );
}
export function IdentityNotifications() {
  const identity = useWorkspace();
  const selectedWorkspaceId = identity.selectedWorkspace?.id ?? null;
  const { request } = useWorkspaceApi();
  const owner = identity.selectedWorkspace?.role === "owner";
  const [workspace, setWorkspace] = useState({
    notificationEmailEnabled: true,
    failedPosts: true,
    disclosureReview: true,
    version: 1,
  });
  const [personal, setPersonal] = useState({
    readyToReview: true,
    dailyDigest: true,
    urgentDecisions: true,
    unfinishedWork: false,
    usageCap: false,
    socialAccounts: true,
    version: 1,
  });
  const [error, setError] = useState("");
  const [busy, setBusy] = useState(false);
  const [loaded, setLoaded] = useState(false);
  useEffect(() => {
    if (!selectedWorkspaceId) {
      setLoaded(false);
      return;
    }
    let live = true;
    setLoaded(false);
    setError("");
    request<{ workspace: typeof workspace; member: typeof personal }>(
      path("/preferences"),
    )
      .then((r) => {
        if (live) {
          setWorkspace(r.workspace);
          setPersonal(r.member);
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
  }, [selectedWorkspaceId, request]);
  const setWorkspacePref = async (
    key: "notificationEmailEnabled" | "failedPosts" | "disclosureReview",
    value: boolean,
  ) => {
    setBusy(true);
    setError("");
    try {
      const r = await request<{ workspace: typeof workspace }>(
        path("/preferences"),
        {
          method: "PATCH",
          body: JSON.stringify({
            workspaceVersion: workspace.version,
            [key]: value,
          }),
        },
      );
      setWorkspace(r.workspace);
    } catch (e) {
      setError(messageOf(e));
    } finally {
      setBusy(false);
    }
  };
  const setPersonalPref = async (
    key: keyof Omit<typeof personal, "version">,
    value: boolean,
  ) => {
    setBusy(true);
    setError("");
    try {
      const r = await request<{ member: typeof personal }>(
        path("/preferences"),
        {
          method: "PATCH",
          body: JSON.stringify({
            memberVersion: personal.version,
            personal: { [key]: value },
          }),
        },
      );
      setPersonal(r.member);
    } catch (e) {
      setError(messageOf(e));
    } finally {
      setBusy(false);
    }
  };
  return (
    <>
      {!selectedWorkspaceId ? (
        <p role="status">
          Choose a workspace to load notification preferences.
        </p>
      ) : !loaded ? (
        <p role={error ? "alert" : "status"}>
          {error || "Loading notification preferences…"}
        </p>
      ) : (
        <>
          <section className="settings-section">
            <h2 className="label">This workspace</h2>
            <p>
              Preference intent only. Email delivery is not confirmed by saving
              these settings.
              {!owner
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
                  {owner ? (
                    <Toggle
                      label={label}
                      value={workspace[key]}
                      onChange={(v) => void setWorkspacePref(key, v)}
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
                    value={personal[key]}
                    onChange={(v) => void setPersonalPref(key, v)}
                  />
                </InfoRow>
              ))}
            </div>
          </section>
        </>
      )}
      {busy && <p role="status">Saving preference…</p>}
      {error && (
        <p role="alert">
          {error} Refresh to load the latest saved preference before trying
          again.
        </p>
      )}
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
