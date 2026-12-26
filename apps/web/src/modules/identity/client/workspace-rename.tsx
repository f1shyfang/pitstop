"use client";
import { useAuth } from "@clerk/nextjs";
import { useCallback, useEffect, useRef, useState } from "react";
import { Button } from "@/components/fastlane/ui";
import { useWorkspace } from "@/components/providers/workspace-provider";
import { ApiError, useWorkspaceApi } from "@/lib/client/api-fetch";

import {
  useRenameRecovery,
  type WorkspaceDetail,
} from "./workspace-rename-recovery";

function normalize(value: string) {
  return value.trim().normalize("NFC");
}
function validName(value: string) {
  return (
    value.length > 0 &&
    value.length <= 100 &&
    [...value].length <= 80 &&
    ![...value].some(
      (char) => char.charCodeAt(0) < 32 || char.charCodeAt(0) === 127,
    )
  );
}
function readDetail(
  value: unknown,
  id: string,
): WorkspaceDetail & { joinedAt: unknown } {
  if (!value || typeof value !== "object")
    throw Error("Invalid workspace detail");
  const result = value as {
    workspace?: {
      id?: unknown;
      name?: unknown;
      role?: unknown;
      joinedAt?: unknown;
    };
    version?: unknown;
  };
  if (
    typeof result.workspace?.name !== "string" ||
    !validName(result.workspace.name) ||
    result.workspace.id !== id ||
    (result.workspace.role !== "owner" && result.workspace.role !== "member") ||
    !Number.isSafeInteger(result.version) ||
    Number(result.version) < 1
  )
    throw Error("Invalid workspace detail");
  return {
    name: result.workspace.name,
    version: Number(result.version),
    role: result.workspace.role,
    joinedAt: result.workspace.joinedAt,
  };
}
export function WorkspaceRename({
  notify,
}: {
  notify: (message: string) => void;
}) {
  const identity = useWorkspace();
  const auth = useAuth();
  const workspace = identity.selectedWorkspace;
  if (
    !auth.isLoaded ||
    !auth.isSignedIn ||
    !auth.sessionId ||
    identity.status !== "ready" ||
    !identity.actor ||
    !workspace
  )
    return null;
  const key = JSON.stringify([
    auth.sessionId,
    identity.actor.id,
    identity.generation,
    workspace.id,
    workspace.joinedAt,
    workspace.role,
  ]);
  return <ScopedWorkspaceRename key={key} notify={notify} />;
}

function ScopedWorkspaceRename({
  notify,
}: {
  notify: (message: string) => void;
}) {
  const identity = useWorkspace();
  const { request } = useWorkspaceApi();
  const memory = useRenameRecovery();
  const workspace = identity.selectedWorkspace;
  const actorId = identity.actor?.id;
  const generation = identity.generation;
  const id = workspace?.id;
  const role = workspace?.role;
  const joinedAt = workspace?.joinedAt;
  const [record, setRecord] = useState(() => memory.current);
  const { detail, draft, conflict, unresolved } = record;
  const [loading, setLoading] = useState(true);
  const [saving, setSaving] = useState(false);
  const [error, setError] = useState("");
  const [fresh, setFresh] = useState(false);
  const [review, setReview] = useState(draft !== undefined);
  const mounted = useRef(false);
  const read = useRef<AbortController | null>(null);
  const writing = useRef(false);
  const latest = useRef({ identity, request });
  latest.current = { identity, request };
  const current = useCallback(() => {
    const state = latest.current.identity.current();
    return (
      mounted.current &&
      state.status === "ready" &&
      state.generation === generation &&
      state.actor?.id === actorId &&
      state.selectedWorkspace?.id === id &&
      state.selectedWorkspace?.role === role &&
      state.selectedWorkspace?.joinedAt === joinedAt
    );
  }, [actorId, generation, id, role, joinedAt]);
  const remember = useCallback(
    (next: typeof memory.current) => {
      memory.current = next;
      setRecord(next);
    },
    [memory],
  );
  const load = useCallback(async () => {
    if (!id || !current() || read.current || writing.current) return;
    const controller = new AbortController();
    read.current = controller;
    setFresh(false);
    setLoading(true);
    setError("");
    try {
      const result = readDetail(
        await latest.current.request<unknown>(
          "/api/identity/workspaces/:workspaceId",
          {
            signal: controller.signal,
          },
        ),
        id,
      );
      if (!current() || controller.signal.aborted) return;
      // GET carries the actual membership date. PATCH currently returns
      // workspace creation time, so only use this check on detail reads.
      if (!joinedAt || result.joinedAt !== joinedAt) {
        remember({});
        setError(
          "Workspace membership could not be verified. Reload the current workspace.",
        );
        await latest.current.identity.refresh("resource-denied");
        return;
      }
      const prior = memory.current;
      if (result.role === "member") {
        remember({ detail: result });
      } else {
        if (
          (prior.detail &&
            (result.version < prior.detail.version ||
              (result.version === prior.detail.version &&
                result.name !== prior.detail.name))) ||
          (prior.conflict !== undefined && result.version <= prior.conflict)
        )
          throw Error("Stale workspace detail");
        remember({
          ...prior,
          detail: result,
          conflict: undefined,
          unresolved:
            prior.unresolved !== undefined && result.version <= prior.unresolved
              ? prior.unresolved
              : undefined,
        });
      }
      setFresh(true);
    } catch (cause) {
      if (current() && !controller.signal.aborted)
        setError(
          cause instanceof ApiError
            ? cause.message
            : "Workspace details could not be verified. Reload the current name.",
        );
    } finally {
      if (read.current === controller) {
        read.current = null;
        if (current()) setLoading(false);
      }
    }
  }, [id, current, memory, remember, joinedAt]);
  useEffect(() => {
    mounted.current = true;
    void load();
    return () => {
      mounted.current = false;
      read.current?.abort();
      read.current = null;
    };
  }, [load]);
  const cancel = () => {
    if (!current() || writing.current) return;
    remember({ ...memory.current, draft: undefined });
    setError("");
  };
  const keepCurrent = async () => {
    if (
      !current() ||
      writing.current ||
      !fresh ||
      draft === undefined ||
      normalize(draft) !== detail?.name
    )
      return;
    cancel();
    try {
      await identity.refresh();
    } catch {
      if (current())
        setError(
          "The current name was kept. The workspace list could not refresh.",
        );
    }
  };
  const save = async () => {
    if (
      !current() ||
      role !== "owner" ||
      !id ||
      !detail ||
      detail.role === "member" ||
      draft === undefined ||
      review ||
      !fresh ||
      read.current ||
      writing.current
    )
      return;
    const name = normalize(draft);
    if (name === detail.name || !validName(name)) return;
    const version = detail.version;
    writing.current = true;
    setSaving(true);
    setError("");
    // Abort or remount can hide a committed write. Record the risk before dispatch.
    remember({ ...record, unresolved: version });
    try {
      const result = readDetail(
        await request<unknown>("/api/identity/workspaces/:workspaceId", {
          method: "PATCH",
          body: JSON.stringify({ name, version }),
        }),
        id,
      );
      if (!current()) return;
      if (
        result.version !== version + 1 ||
        result.name !== name ||
        result.role === "member"
      )
        throw Error("Unverified rename acknowledgement");
      remember({ detail: result });
      try {
        await identity.refresh();
        const after = identity.current();
        // An own refresh can remount the editor. The provider closure still
        // rejects session replacement and a different membership.
        if (
          after.status === "ready" &&
          after.actor?.id === actorId &&
          after.selectedWorkspace?.id === id &&
          after.selectedWorkspace.role === "owner" &&
          after.selectedWorkspace.joinedAt === joinedAt &&
          (after.generation === generation ||
            (after.generation === generation + 2 &&
              after.selectedWorkspace.name === name))
        )
          notify("Workspace name saved.");
      } catch {
        if (current())
          setError(
            "Workspace name saved. Reload the workspace list to see the latest name.",
          );
      }
    } catch (cause) {
      if (!current()) return;
      const status = cause instanceof ApiError ? cause.status : 0;
      if (status === 400 || status === 422) remember(record);
      else {
        if (status === 409) remember({ ...record, conflict: version });
        setReview(true);
        setFresh(false);
      }
      setError(
        cause instanceof ApiError
          ? cause.message
          : "The name save is unconfirmed. Reload the current workspace name before saving again.",
      );
    } finally {
      writing.current = false;
      if (current()) setSaving(false);
    }
  };
  if (!workspace) return null;
  const owner = role === "owner" && detail?.role !== "member";
  return (
    <section className="surface section-space" aria-label="Workspace details">
      <h2 className="label">Workspace details</h2>
      <div className="info-row">
        <div>
          <strong>{detail?.name ?? workspace.name}</strong>
          <p>
            {owner
              ? "Only the owner can rename this workspace."
              : "Only the workspace owner can rename it."}
          </p>
        </div>
        {owner && (
          <Button
            disabled={
              !detail || !fresh || loading || saving || draft !== undefined
            }
            onClick={() => {
              if (detail && fresh && current()) {
                remember({ ...record, draft: detail.name });
                setReview(unresolved !== undefined);
                setError("");
              }
            }}
          >
            Rename
          </Button>
        )}
      </div>
      {loading && <p role="status">Loading workspace details…</p>}
      {error && <p role="alert">{error}</p>}
      {unresolved !== undefined && !saving && (
        <p role="status">
          The earlier save is unconfirmed and may still finish. Cancel discards
          local edits. It does not undo that request.
        </p>
      )}
      {draft === undefined && (
        <Button disabled={loading || saving} onClick={() => void load()}>
          {detail ? "Reload workspace details" : "Retry workspace details"}
        </Button>
      )}
      {owner && draft !== undefined && (
        <form
          onSubmit={(event) => {
            event.preventDefault();
            void save();
          }}
        >
          <label>
            Workspace name
            <input
              value={draft}
              maxLength={100}
              disabled={saving}
              required
              onChange={(event) => {
                if (!current() || writing.current) return;
                remember({ ...memory.current, draft: event.target.value });
              }}
            />
          </label>
          {!validName(normalize(draft)) && !error && (
            <p role="alert">
              Workspace name must contain 1–80 visible characters.
            </p>
          )}
          {review && (
            <div>
              <p>
                {conflict !== undefined
                  ? "The workspace changed. Reload its current name before reviewing your draft."
                  : "Your draft is unchanged. Review the current saved name before using its version."}
              </p>
              {fresh && detail && (
                <p>
                  Current saved name: {detail.name}. Version {detail.version}.
                </p>
              )}
              <Button disabled={loading || saving} onClick={() => void load()}>
                Reload current workspace name
              </Button>
              {fresh && detail && normalize(draft) === detail.name && (
                <Button
                  disabled={loading || saving}
                  onClick={() => void keepCurrent()}
                >
                  Keep current workspace name
                </Button>
              )}
              {fresh && detail && (
                <Button
                  disabled={loading || saving}
                  onClick={() => {
                    if (current()) setReview(false);
                  }}
                >
                  Use current version for this draft
                </Button>
              )}
            </div>
          )}
          <Button
            type="submit"
            className="dark"
            disabled={
              !fresh ||
              loading ||
              saving ||
              review ||
              !validName(normalize(draft)) ||
              normalize(draft) === detail?.name
            }
          >
            Save name
          </Button>
          <Button disabled={saving} onClick={cancel}>
            Cancel
          </Button>
        </form>
      )}
    </section>
  );
}
